/**
 * `mutation.field(args, { optimistic: { ... } })`: the values to show while the
 * mutation runs. The literal is read like a selection: every key written in it is
 * selected on the mutation's result (the server's value replaces it there), and the
 * runtime gets, per object in the literal, how to find that object in query data
 * (its typename and key fields), so it never looks at the schema.
 *
 * The literal is read from syntax and the schema. The checker is asked only about the
 * options around it: whether a spread, a variable or a computed name there may carry
 * an `optimistic`, `remove` or `insert` the compiler cannot read (one round trip for
 * their types, one for their properties).
 */
import {
  getNamedType,
  isInputObjectType,
  getNullableType,
  isCompositeType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
  parse,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLInputType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type SelectionSetNode,
} from 'graphql';
import type { Ast, Sync } from './backend.ts';
import { codes, type Code, type RecipeId } from './diagnostics.ts';
import {
  createSelectionSet,
  type ArgValue,
  type Argument,
  type DataSource,
  type FeedOrigin,
  type InsertCheck,
  type NullableShape,
  type OptimisticShape,
  type OptimisticValue,
  type SelectionSet,
  type ValueCheck,
  type ValuePlain,
  type WrittenObject,
} from './ir.ts';
import { printValue } from './print.ts';
import type { SchemaModel } from './schema.ts';

/** What the analysis of a module lends the optimistic literal's analysis. */
export interface OptimisticHost {
  readonly kind: typeof Ast.SyntaxKind;
  readonly schema: SchemaModel;
  /** The fields that identify an object of a type. */
  keyFieldsOf(type: string): readonly string[];
  /** Whether the config's `keys` says the type has no key (`keys: { Team: null }`). */
  keyless?(type: string): boolean;
  readonly sync: typeof Sync;
  readonly checker: Sync.Checker;
  /** Runs checker requests (their `.gen` forms) in one round trip. */
  batch<T>(requests: readonly Generator<unknown, T, any>[]): T[];
  /** The types of nodes, asked in one round trip. */
  typesOf(nodes: readonly Ast.Node[]): Sync.Type[];
  skipOuter(node: Ast.Node): Ast.Node;
  nameOfProperty(name: Ast.Node | undefined): string | undefined;
  text(node: Ast.Node): string;
  /** The schema typenames the value of an expression holds (lists too): what query data it is. */
  carriedAt(node: Ast.Node): readonly string[];
  /**
   * The object literal a name holds when the module declares it as a `const` literal and only
   * spreads it (nothing changes it or hands it on): its properties are known where it is spread.
   */
  knownObject?(node: Ast.Node): Ast.ObjectLiteralExpression | undefined;
  /**
   * The literal a name holds when the module declares it as a `const` of `false`, `undefined`
   * or an array of strings that nothing changes (every use of it is a property's value):
   * `refetch: TODOS` reads as `refetch: ['Todo']`.
   */
  knownLiteral?(node: Ast.Node): Ast.Node | undefined;
  /** Reports `message` with the recipe for its cause, which says what the fix is for this case. */
  report<C extends Code>(code: C, node: Ast.Node, message: string, recipe: RecipeId<C>): void;
}

/**
 * The key fields of a type: the configured `keyFields` it has without arguments, in the
 * config's order. The one place that decides what identifies an object: selections add
 * them, the runtime tells objects apart by them, Graphcache's generated `keys` use them.
 */
export function keyFieldsOf(schema: SchemaModel, keyFields: readonly string[], type: string, keys: Readonly<Record<string, readonly string[] | null>> = {}): readonly string[] {
  // The config's `keys` for the type: its own key fields, or none (`null`).
  if (Object.hasOwn(keys, type)) return keys[type] ?? [];
  return keyFields.filter((name) => schema.field(type, name)?.args.length === 0);
}

/**
 * The fields that find an object of `type` on screen for an optimistic value: the
 * configured key fields, or `id` when the config turns adding them to selections off.
 */
export function identityFields(schema: SchemaModel, keyFields: readonly string[], type: string, keys: Readonly<Record<string, readonly string[] | null>> = {}): readonly string[] {
  return keyFieldsOf(schema, keyFields.length ? keyFields : ['id'], type, keys);
}

/**
 * What is wrong with the config's `keys` for the schema: each names an object type, and each
 * key field is a field of it without arguments that holds a scalar or an enum (a key is a value
 * the object has, never an object). Empty when nothing is.
 */
export function keysProblems(schema: SchemaModel, keys: Readonly<Record<string, readonly string[] | null>>): string[] {
  const problems: string[] = [];
  for (const [type, fields] of Object.entries(keys)) {
    const named = schema.type(type);
    if (!named) {
      problems.push(`keys: { ${type}: ... }: there is no type ${type} in the schema.`);
      continue;
    }
    if (!isObjectType(named)) {
      const members = schema.isAbstract(type) ? ` Name each type it can be (${schema.possibleTypes(type).slice(0, 3).join(', ')}${schema.possibleTypes(type).length > 3 ? ', ...' : ''}).` : '';
      problems.push(`keys: { ${type}: ... }: ${type} is not an object type; keys are an object type's.${members}`);
      continue;
    }
    for (const name of fields ?? []) {
      const field = schema.field(type, name);
      if (!field) problems.push(`keys: { ${type}: [...] }: ${type} has no field "${name}".`);
      else if (field.args.length) problems.push(`keys: { ${type}: [...] }: ${type}.${name} takes arguments; a key field takes none.`);
      else if (isCompositeType(getNamedType(field.type))) {
        problems.push(`keys: { ${type}: [...] }: ${type}.${name} is ${String(field.type)}, an object; a key field holds a value (a scalar or an enum) of ${type} itself.`);
      }
    }
  }
  return problems;
}

/** Option names whose value the compiler reads in the call: hidden ones (a variable, a spread, a computed name) are errors. */
export const READ_OPTIONS = ['optimistic', 'patch', 'remove', 'insert'] as const;
export type ReadOption = (typeof READ_OPTIONS)[number];

/** The options the compiler read in a mutation call, each the value written for it (the last one, as in JavaScript). */
export type ReadOptions = Partial<Record<ReadOption, Ast.Node>>;

/** The options a mutation call takes (MutationOptions in the runtime). */
export const MUTATION_OPTIONS = ['context', 'directives', 'optimistic', 'patch', 'refetch', 'remove', 'insert'] as const;

export const listed = (names: readonly string[], joint = 'or') =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${joint} ${names[names.length - 1]}`;

/** What each option is, how it is written, and why the compiler has to see it. */
const OPTION: Record<ReadOption, { what: string; example: string; why: string }> = {
  optimistic: {
    what: 'an optimistic value',
    example: 'optimistic: { id: todo.id, done: true }',
    why: 'it selects every field an optimistic value writes',
  },
  patch: {
    what: 'a patch',
    example: "patch: { __typename: 'Todo', id: todo.id, done: true }",
    why: 'it checks which objects and fields a patch writes',
  },
  remove: {
    what: 'objects to remove',
    example: 'remove: todo',
    why: 'it selects the key fields of the objects remove takes',
  },
  insert: {
    what: 'an insert',
    example: 'insert: { into: query.todos(), value: { id: temporaryId(), text } }',
    why: 'it resolves the list insert.into names',
  },
};
const whats = (options: readonly string[]) => listed(options.map((option) => OPTION[option as ReadOption].what));
const examples = (options: readonly string[]) => listed(options.map((option) => `{ ${OPTION[option as ReadOption].example} }`));
const whys = (options: readonly string[]) => listed(options.map((option) => OPTION[option as ReadOption].why), 'and');

/**
 * The `optimistic`, `remove` and `insert` properties of a mutation call's options. The
 * options have to be an object literal the compiler reads completely, as far as those go:
 * a variable, a spread or a computed name whose type may carry one of them is reported,
 * once, naming the ones it may carry (it could hide the value, or replace the one the
 * compiler read and selected fields for, or resolved the list of). Ones whose type cannot
 * have them, like `{ context }`, are fine. An option a reported place may hold is not read.
 */
export function readOptions(host: OptimisticHost, options: Ast.Node | undefined, where: string): ReadOptions {
  const k = host.kind;
  if (!options) return {};
  const node = host.skipOuter(options);
  if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') return {};
  if (node.kind !== k.ObjectLiteralExpression) {
    const held = mayHold(host, [node], READ_OPTIONS)[0]!;
    if (held.length) {
      host.report(codes.optimisticLiteral, options,
        `Write the options of ${where} as an object literal in the call, like ${examples(held)}, not "${host.text(options)}": ` +
        `its type allows ${whats(held)}, and the compiler has to see ${held.length > 1 ? 'them' : 'that'}: ${whys(held)}.`, 'options');
    }
    return {};
  }
  const entries = optionEntries(host, node as Ast.ObjectLiteralExpression);
  const read: ReadOptions = {};
  const hidden = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'named' || !(READ_OPTIONS as readonly string[]).includes(entry.name)) continue;
    const option = entry.name as ReadOption;
    const property = entry.property;
    if (property.kind === k.PropertyAssignment) continue;
    // `remove` names objects read from query data, so `{ remove }` is read like `{ remove: remove }`.
    const literal = option === 'optimistic' || option === 'patch';
    if (property.kind === k.ShorthandPropertyAssignment && !literal) continue;
    host.report(codes.optimisticLiteral, property,
      option === 'optimistic' && property.kind === k.ShorthandPropertyAssignment
        ? 'Write the optimistic value as an object literal in the call, { optimistic: { id: todo.id, done: !todo.done } }, ' +
            'not as a variable: the compiler selects every field written in it, so it has to see them.'
        : option === 'patch' && property.kind === k.ShorthandPropertyAssignment
          ? "Write the patch as an object literal in the call, { patch: { __typename: 'Todo', id: todo.id, done: true } }, " +
              'not as a variable: the compiler checks every object and field written in it, so it has to see them.'
          : `Write ${option} as a property with its value, like { ${OPTION[option].example} }: the compiler has to see it (${OPTION[option].why}).`, literal && property.kind === k.ShorthandPropertyAssignment ? 'variable' : 'options');
  }
  // What a spread or a computed name may set, by its type: only what nothing written after it sets again.
  const spreads = entries.filter((entry): entry is SpreadEntry => entry.kind === 'spread');
  const computed = entries.filter((entry): entry is ComputedEntry => entry.kind === 'computed');
  const carrying = mayHold(host, spreads.map((entry) => host.skipOuter(entry.spread.expression)), READ_OPTIONS);
  const naming = mayName(host, computed.map((entry) => host.skipOuter(entry.name.expression)), READ_OPTIONS);
  const may = new Map<OptionEntry, readonly string[]>([
    ...spreads.map((entry, index) => [entry, carrying[index]!] as const),
    ...computed.map((entry, index) => [entry, naming[index]!] as const),
  ]);
  /** The options an entry may set that no entry after it sets for sure. */
  const last = (at: number, names: readonly string[]) => names.filter((name) =>
    !entries.slice(at + 1).some((later) => later.kind === 'named' && later.name === name));
  entries.forEach((entry, at) => {
    if (entry.kind === 'named') {
      if (!(READ_OPTIONS as readonly string[]).includes(entry.name)) return;
      const option = entry.name as ReadOption;
      const property = entry.property;
      const value = property.kind === k.PropertyAssignment
        ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment && option !== 'optimistic' && option !== 'patch'
          ? (property as Ast.ShorthandPropertyAssignment).name
          : undefined;
      if (value) {
        read[option] = value;
        hidden.delete(option);
      } else hidden.add(option);
      return;
    }
    const held = last(at, may.get(entry) ?? []);
    if (!held.length) return;
    for (const option of held) hidden.add(option);
    if (entry.kind === 'spread') {
      const spread = entry.spread;
      const replaced = held.filter((option) => read[option as ReadOption]);
      host.report(codes.optimisticLiteral, spread,
        `"${host.text(spread.expression)}" may hold ${whats(held)}, which would ` +
        `${replaced.length ? `replace the ${replaced.length > 1 ? `${listed(replaced, 'and')} options` : 'one'} written here` : 'be hidden'} ` +
        `when the options of ${where} are spread: the compiler reads ${held.length > 1 ? 'them' : 'it'} in the call (${whys(held)}). ` +
        `Spread only options without ${held.length > 1 ? 'them' : 'one'} (a type without ${held.length > 1 ? '' : 'an '}` +
        `${listed(held.map((option) => `"${option}"`))} ${held.length > 1 ? 'properties' : 'property'}, like { context }), or write ` +
        `${held.length > 1 ? 'them' : 'it'} in the call after the spread, where ${held.length > 1 ? 'they win' : 'it wins'}: { ...rest, ${OPTION[held[0] as ReadOption].example} }.`, 'spread-options');
    } else {
      host.report(codes.optimisticLiteral, entry.name,
        `Write the options of ${where} with plain names, like ${examples(held)}: "${host.text(entry.name)}" may be ` +
        `${listed(held.map((option) => `"${option}"`))}, and the compiler has to see ${whats(held)}: ${whys(held)}.`, 'options');
    }
  });
  // Written before a spread that may replace it, or next to a name that may be it: not what runs.
  for (const option of hidden) delete read[option as ReadOption];
  return read;
}

interface NamedEntry { readonly kind: 'named'; readonly name: string; readonly property: Ast.ObjectLiteralElementLike }
interface SpreadEntry { readonly kind: 'spread'; readonly spread: Ast.SpreadAssignment }
interface ComputedEntry { readonly kind: 'computed'; readonly name: Ast.ComputedPropertyName }
type OptionEntry = NamedEntry | SpreadEntry | ComputedEntry;

/**
 * The properties of an options literal in the order they apply: a spread of an object the
 * module declares as a `const` literal and only spreads (`const options = { refetch: false }`)
 * is its properties, read where it is spread; any other spread is what its type may hold.
 */
function optionEntries(host: OptimisticHost, literal: Ast.ObjectLiteralExpression, seen = new Set<Ast.Node>()): OptionEntry[] {
  const k = host.kind;
  const out: OptionEntry[] = [];
  for (const property of literal.properties) {
    if (property.kind === k.SpreadAssignment) {
      const spread = property as Ast.SpreadAssignment;
      const known = host.knownObject?.(host.skipOuter(spread.expression));
      if (known && !seen.has(known)) out.push(...optionEntries(host, known, new Set([...seen, known])));
      else out.push({ kind: 'spread', spread });
      continue;
    }
    const nameNode = (property as Ast.PropertyAssignment).name as Ast.Node | undefined;
    const name = host.nameOfProperty(nameNode);
    if (name !== undefined) out.push({ kind: 'named', name, property });
    else if (nameNode?.kind === k.ComputedPropertyName) out.push({ kind: 'computed', name: nameNode as Ast.ComputedPropertyName });
  }
  return out;
}


/**
 * The `refetch` a mutation call gives, as far as the compiler can tell: none, `false`, a
 * list of type names, or `unknown` (a variable, a spread that may hold one) with what it is.
 */
export type RefetchOption =
  | { readonly kind: 'none' }
  | { readonly kind: 'false' }
  | { readonly kind: 'types'; readonly types: readonly string[] }
  | { readonly kind: 'unknown'; readonly text: string };

export function refetchOption(host: OptimisticHost, options: Ast.Node | undefined): RefetchOption {
  const k = host.kind;
  if (!options) return { kind: 'none' };
  const node = host.skipOuter(options);
  if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') return { kind: 'none' };
  if (node.kind !== k.ObjectLiteralExpression) {
    return mayHold(host, [node], ['refetch'])[0]!.length ? { kind: 'unknown', text: host.text(options) } : { kind: 'none' };
  }
  const entries = optionEntries(host, node as Ast.ObjectLiteralExpression);
  const spreads = entries.filter((entry): entry is SpreadEntry => entry.kind === 'spread');
  const carrying = mayHold(host, spreads.map((entry) => host.skipOuter(entry.spread.expression)), ['refetch']);
  let found: RefetchOption = { kind: 'none' };
  for (const entry of entries) {
    if (entry.kind === 'spread') {
      if (carrying[spreads.indexOf(entry)]!.length) found = { kind: 'unknown', text: host.text(entry.spread.expression) };
      continue;
    }
    if (entry.kind === 'computed') continue;
    if (entry.name !== 'refetch') continue;
    if (entry.property.kind !== k.PropertyAssignment) {
      found = { kind: 'unknown', text: 'refetch' };
      continue;
    }
    const written = host.skipOuter((entry.property as Ast.PropertyAssignment).initializer);
    // A `const` the module declares with a literal: as if written here.
    const value = (written.kind === k.Identifier && host.knownLiteral?.(written)) || written;
    if (value.kind === k.FalseKeyword) found = { kind: 'false' };
    else if (value.kind === k.Identifier && host.text(value) === 'undefined') found = { kind: 'none' };
    else if (value.kind === k.ArrayLiteralExpression && (value as Ast.ArrayLiteralExpression).elements.every((element) =>
      host.skipOuter(element).kind === k.StringLiteral || host.skipOuter(element).kind === k.NoSubstitutionTemplateLiteral)) {
      found = { kind: 'types', types: (value as Ast.ArrayLiteralExpression).elements.map((element) => (host.skipOuter(element) as Ast.StringLiteral).text) };
    } else found = { kind: 'unknown', text: host.text((entry.property as Ast.PropertyAssignment).initializer) };
  }
  return found;
}

/** The members of a type, unions taken apart, without `null` and `undefined`. */
function members(host: OptimisticHost, type: Sync.Type): Sync.Type[] {
  const { TypeFlags } = host.sync;
  const all = type.flags & TypeFlags.Union ? [...(type as Sync.UnionOrIntersectionType).getTypes()] : [type];
  return all.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never)));
}

/** Types the checker cannot tell the properties or values of. */
const looseFlags = (host: OptimisticHost) => {
  const { TypeFlags } = host.sync;
  return TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional |
    TypeFlags.NonPrimitive | TypeFlags.Substitution;
};

/** Per node: which of `names` its value may have as a property (declared, or by an index signature), by its type. */
function mayHold(host: OptimisticHost, nodes: readonly Ast.Node[], names: readonly string[]): string[][] {
  if (!nodes.length) return [];
  const { TypeFlags } = host.sync;
  const loose = looseFlags(host);
  const objects = TypeFlags.Object | TypeFlags.Intersection;
  const perNode = host.typesOf(nodes).map((type) => members(host, type));
  const asked = [...new Set(perNode.flatMap((list) => list.filter((member) => !(member.flags & loose) && member.flags & objects)))];
  const answers = host.batch<unknown>([
    ...asked.flatMap((member) => names.map((name) => host.checker.getPropertyOfType.gen(member, name))),
    ...asked.map((member) => host.checker.getIndexInfosOfType.gen(member)),
  ]);
  const indexed = (index: number) => (answers[asked.length * names.length + index] as readonly unknown[]).length > 0;
  const known = new Map(asked.map((member, index) =>
    [member, names.filter((_, at) => !!answers[index * names.length + at] || indexed(index))]));
  return perNode.map((list) => names.filter((name) => list.some((member) => !!(member.flags & loose) || known.get(member)?.includes(name))));
}

/** Per node: which of `names` its value may be, by its type. */
function mayName(host: OptimisticHost, nodes: readonly Ast.Node[], names: readonly string[]): string[][] {
  if (!nodes.length) return [];
  const { TypeFlags } = host.sync;
  const loose = looseFlags(host);
  return host.typesOf(nodes).map((type) => {
    const all = members(host, type);
    return names.filter((name) => all.some((member) =>
      member.flags & TypeFlags.StringLiteral ? (member as Sync.StringLiteralType).value === name
        : !!(member.flags & (loose | TypeFlags.String | TypeFlags.TemplateLiteral | TypeFlags.StringMapping))));
  });
}

/**
 * Reads the optimistic value of a call of `field`: selects what it writes in `set`
 * (the selections on the field's result) and returns its shape, or reports why it
 * cannot be shown and returns undefined.
 */
export function optimisticShape(
  host: OptimisticHost,
  field: GraphQLField<unknown, unknown>,
  value: Ast.Node,
  set: SelectionSet | undefined,
): OptimisticShape | undefined {
  if (isListType(getNullableType(field.type))) {
    host.report(codes.optimisticList, value,
      `${field.name}() returns a list (${String(field.type)}); an optimistic value changes objects that are on screen, found by ` +
      'their key fields, and cannot add to or remove from a list. Leave it out: lists refresh when the mutation returns ' +
      '(insert: and remove: next to optimistic change lists while it runs).', 'result');
    return undefined;
  }
  const type = host.schema.compositeFieldType(field);
  if (!type || !set) return typedShape(host, field, value);
  // A mutation that takes no key of what it returns, as an argument or a field of an input
  // object it takes (`updateTodo(input: { id, ... })`), makes the object: it has no id yet.
  const keys = host.keyFieldsOf(type);
  const creates = !field.args.some((arg) => {
    const named = getNamedType(arg.type);
    return keys.includes(arg.name) || (isInputObjectType(named) && keys.some((key) => key in named.getFields()));
  });
  return objectShape(host, value, type, set, `${field.name}()`, creates);
}

/**
 * The optimistic value of a mutation that returns a scalar (`toggleWebhooks(id): Boolean`):
 * there is no result to shape it after, so it is one object, or an array of them, each
 * saying which type it is: `{ __typename: 'Repository', id, webhooksEnabled: true }`.
 * Nothing is selected for it; the queries it changed are asked again once the mutation
 * succeeds. The shape has one entry per type in `typed`.
 */
function typedShape(host: OptimisticHost, field: GraphQLField<unknown, unknown>, value: Ast.Node): OptimisticShape | undefined {
  return typedPatch(host, field, value, 'optimistic');
}

/**
 * The `patch` option of any mutation call: objects the result does not return, written as a
 * scalar mutation's optimistic value is (one object literal with `__typename` and key fields,
 * or a list of them), checked the same way. `{ __typename: 'Query', openCount: n }` writes
 * fields of the root. Nothing is selected for it.
 */
export function patchShape(
  host: OptimisticHost,
  field: GraphQLField<unknown, unknown>,
  value: Ast.Node,
  writes?: Record<string, string[]>,
): OptimisticShape | undefined {
  return typedPatch(host, field, value, 'patch', writes);
}

/** `writes` gets the fields each type's objects are written with, key fields left out (for `tactiql print`). */
function typedPatch(
  host: OptimisticHost,
  field: GraphQLField<unknown, unknown>,
  value: Ast.Node,
  option: 'optimistic' | 'patch',
  writes?: Record<string, string[]>,
): OptimisticShape | undefined {
  const k = host.kind;
  // One object, a list of them, or a list made with `map` (`flatMap`, after `filter`): the
  // callback's literal is the shape of every object the list has, however many that is.
  // Each written as a condition too (`c ? { ... } : null`, `c && [...]`): each arm alone.
  const items = alternatives(host, value).nodes
    .flatMap((arm) => listItems(host, arm) ?? [arm])
    .flatMap((item) => alternatives(host, item).nodes);
  const where = `${field.name}()`;
  const label = option === 'patch' ? 'patch' : 'optimistic value';
  const typed: Record<string, OptimisticShape> = {};
  let ok = true;
  for (const item of items) {
    const literal = host.skipOuter(item);
    if (literal.kind !== k.ObjectLiteralExpression) {
      ok = false;
      host.report(codes.optimisticPatch, item,
        (option === 'patch'
          ? `The patch of ${where} names the objects it changes: write each `
          : `${where} returns ${String(field.type)}, not an object, so its optimistic value names the objects it changes: write each `) +
        `as an object literal, like { __typename: 'Todo', id: todo.id, done: true }, or a list of them made with ` +
        `todos.map((todo) => ({ __typename: 'Todo', id: todo.id, done: true })), not "${host.text(item)}", so the compiler ` +
        'sees which type each is and which fields it writes.', 'literal');
      continue;
    }
    let typename: string | undefined;
    let dynamic: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      const shorthand = property.kind === k.ShorthandPropertyAssignment;
      if ((property.kind !== k.PropertyAssignment && !shorthand) || host.nameOfProperty((property as Ast.PropertyAssignment).name) !== '__typename') continue;
      const written = shorthand ? (property as Ast.ShorthandPropertyAssignment).name : (property as Ast.PropertyAssignment).initializer;
      const given = host.skipOuter(written);
      if (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral) {
        typename = (given as Ast.StringLiteral).text;
        dynamic = undefined;
      } else {
        typename = undefined;
        dynamic = written;
      }
    }
    if (dynamic) {
      ok = false;
      host.report(codes.optimisticTypename, dynamic,
        `Write the __typename of the object the ${label} of ${where} changes as a string literal, like ` +
        `{ __typename: 'Todo', id: todo.id, done: true }, not "${host.text(dynamic)}": the compiler reads which type it is to ` +
        'check its fields, and the runtime finds the objects to change by it.', 'literal');
      continue;
    }
    const type = typename === undefined ? undefined : host.schema.schema.getType(typename);
    if (!type || !isObjectType(type)) {
      ok = false;
      host.report(codes.optimisticPatch, item,
        (option === 'patch'
          ? `The patch of ${where} names each object it changes by its type: write which object it changes`
          : `${where} returns ${String(field.type)}, so its optimistic value cannot be shaped like the result: write which object it changes`) +
        `, with its type, its key fields and the fields to show, like { __typename: 'Todo', id: todo.id, done: true }` +
        (typename === undefined ? '' : ` ("${typename}" is not an object type of the schema)`) + '.', 'typename');
      continue;
    }
    const shape = type === host.schema.schema.getQueryType() && option === 'patch'
      ? rootShape(host, item, type.name, `the ${type.name} in the ${label} of ${where}`)
      : objectShape(host, item, type.name, createSelectionSet(type.name), `the ${type.name} in the ${label} of ${where}`);
    if (!shape) {
      ok = false;
      continue;
    }
    if (writes) writtenFields(host, literal as Ast.ObjectLiteralExpression, type.name, shape, writes);
    const before = typed[type.name];
    // The same type twice (or an object named twice): one shape with the nested objects of both.
    typed[type.name] = before?.fields || shape.fields ? { ...shape, fields: { ...before?.fields, ...shape.fields } } : shape;
  }
  return ok ? { keys: {}, typed } : undefined;
}

/**
 * The fields a patch's object literal writes, by type, key fields left out; a nested object with
 * key fields is an object of its own, as the runtime patches it (`author: { id, name }` writes
 * `Todo.author` and `User.name`), each arm of a condition alike.
 */
function writtenFields(host: OptimisticHost, literal: Ast.ObjectLiteralExpression, type: string, shape: OptimisticShape, writes: Record<string, string[]>): void {
  const k = host.kind;
  const keys = shape.keys[type] ?? [];
  for (const property of literal.properties) {
    const name = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
      ? host.nameOfProperty((property as Ast.PropertyAssignment).name)
      : undefined;
    if (name === undefined || name === '__typename' || keys.includes(name)) continue;
    if (!writes[type]?.includes(name)) writes[type] = [...(writes[type] ?? []), name];
    const nested = shape.fields?.[name];
    if (!nested || property.kind !== k.PropertyAssignment) continue;
    for (const arm of alternatives(host, (property as Ast.PropertyAssignment).initializer).nodes) {
      const object = host.skipOuter(arm);
      if (object.kind !== k.ObjectLiteralExpression) continue;
      const types = Object.keys(nested.keys);
      const typename = literalTypename(host, object as Ast.ObjectLiteralExpression) ?? (types.length === 1 ? types[0] : undefined);
      if (typename && nested.keys[typename]?.length) writtenFields(host, object as Ast.ObjectLiteralExpression, typename, nested, writes);
    }
  }
}

/** The `__typename` an object literal writes as a string literal. */
function literalTypename(host: OptimisticHost, literal: Ast.ObjectLiteralExpression): string | undefined {
  const k = host.kind;
  for (const property of literal.properties) {
    if (property.kind !== k.PropertyAssignment || host.nameOfProperty((property as Ast.PropertyAssignment).name) !== '__typename') continue;
    const value = host.skipOuter((property as Ast.PropertyAssignment).initializer);
    if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) return (value as Ast.StringLiteral).text;
  }
  return undefined;
}

/** Whether a \`where\` of \`objectShape\` is in a \`patch\` (\`the Ticket in the patch of addComment()\`, and the fields under it). */
const inPatch = (where: string): boolean => /\bpatch of\b/.test(where);

/**
 * A patch of the root (`{ __typename: 'Query', openCount: n }`): fields of the query type
 * without arguments whose values are not objects. An object a root field returns is patched
 * by its own type and key fields. The runtime finds the root at the top of every query's data.
 */
function rootShape(host: OptimisticHost, value: Ast.Node, type: string, where: string): OptimisticShape | undefined {
  const k = host.kind;
  const node = host.skipOuter(value) as Ast.ObjectLiteralExpression;
  let ok = true;
  for (const property of node.properties) {
    const named = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
      ? host.nameOfProperty((property as Ast.PropertyAssignment).name)
      : undefined;
    if (named === undefined) {
      ok = false;
      host.report(codes.optimisticLiteral, property,
        `Write each field of ${where} as "name: value": the compiler checks every field written in a patch, so it has to see its name.`, 'spread');
      continue;
    }
    if (named === '__typename') continue;
    const definition = host.schema.field(type, named);
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, property, `${type} has no field "${named}", so a patch cannot show one.`, 'field');
      continue;
    }
    if (definition.args.length) {
      ok = false;
      host.report(codes.optimisticArguments, property,
        `"${named}" takes arguments, so its value depends on them and cannot be patched. Leave it out: ` +
        'the queries that read it are asked again when the mutation returns.', 'arguments');
      continue;
    }
    if (isCompositeType(getNamedType(definition.type))) {
      ok = false;
      const object = getNamedType(definition.type).name;
      host.report(codes.optimisticTarget, property,
        `${type}.${named} is ${isListType(getNullableType(definition.type)) ? 'a list of objects' : 'an object'}: write a patch of the ${object} itself, ` +
        `{ __typename: '${object}', ${host.keyFieldsOf(object).map((key) => `${key}: …`).join(', ') || '…'}, ... }, or insert into the list ` +
        '(insert: { into, value }); the root takes fields whose values are not objects.', 'root-object');
    }
  }
  return ok ? { keys: { [type]: [] } } : undefined;
}

function objectShape(host: OptimisticHost, value: Ast.Node, type: string, set: SelectionSet, where: string, creates = false, nested = false): OptimisticShape | undefined {
  const k = host.kind;
  // `c ? { ... } : { ... }`, `c ? { ... } : null`, `c && { ... }`: each arm is checked and
  // selected alone, and the runtime finds the objects of the one the call has.
  const arms = alternatives(host, value);
  if (arms.empty || arms.nodes.length !== 1 || arms.nodes[0] !== value) {
    const shapes: OptimisticShape[] = [];
    let ok = true;
    for (const arm of arms.nodes) {
      const shape = objectShape(host, arm, type, set, where, creates, nested);
      if (shape) shapes.push(shape);
      else ok = false;
    }
    return ok ? mergeShapes(shapes) : undefined;
  }
  const node = host.skipOuter(value);
  if (node.kind !== k.ObjectLiteralExpression) {
    host.report(codes.optimisticLiteral, value,
      `Write the optimistic value of ${where} as an object literal with the fields to show, like { id: todo.id, done: true } ` +
      `(or a condition between literals, c ? { ... } : null), not "${host.text(value)}": the compiler selects every field ` +
      'written in it, so it has to see them.', nested ? 'nested-literal' : 'literal');
    return undefined;
  }
  let ok = true;
  const written = new Map<string, { property: Ast.Node; value: Ast.Node }>();
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.PropertyAssignment) {
      const assignment = property as Ast.PropertyAssignment;
      const name = host.nameOfProperty(assignment.name);
      if (name !== undefined) {
        written.set(name, { property, value: assignment.initializer });
        continue;
      }
    } else if (property.kind === k.ShorthandPropertyAssignment) {
      const name = (property as Ast.ShorthandPropertyAssignment).name;
      written.set(host.nameOfProperty(name)!, { property, value: name });
      continue;
    }
    ok = false;
    const spread = property.kind === k.SpreadAssignment;
    host.report(codes.optimisticLiteral, property,
      spread
        ? `Write the fields of ${where} one by one instead of spreading "${host.text((property as Ast.SpreadAssignment).expression)}", ` +
            'like { id: todo.id, done: !todo.done }: every field in an optimistic value is selected by the mutation, and a spread ' +
            'hides which ones (and would copy everything else the object has).'
        : `Write each field of ${where} as "name: value": the compiler selects every field written in an optimistic value, so ` +
            `it has to see its name, and "${host.text(property)}" does not show one.`, 'spread');
  }

  const possible = host.schema.possibleTypes(type);
  let types = possible;
  const typename = written.get('__typename');
  if (typename) {
    const given = host.skipOuter(typename.value);
    if (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral) {
      const name = (given as Ast.StringLiteral).text;
      if (!possible.includes(name)) {
        host.report(codes.optimisticTypename, typename.value,
          `"${name}" is not a type ${where} can be; it can be ${possible.join(', ')}.`, 'wrong');
        return undefined;
      }
      types = [name];
    } else if (host.schema.isAbstract(type)) {
      // Query data's own typename (`subject.__typename`): the types its value can be, each checked.
      const named = literalNames(host, typename.value);
      if (!named?.length || !named.every((name) => possible.includes(name))) {
        host.report(codes.optimisticTypename, typename.value,
          `${where} is a ${type}, which can be ${possible.join(' or ')}: write which one this object is as a string literal, ` +
          `{ __typename: '${possible[0] ?? type}', ... }, or the __typename of query data of that type ({ __typename: ` +
          `${type.charAt(0).toLowerCase() + type.slice(1)}.__typename, ... }), not "${host.text(typename.value)}"` +
          `${named ? '' : ', whose type is a string'}: the compiler selects the fields for the types it can be, and the runtime ` +
          'finds the objects to change by it.', 'literal');
        return undefined;
      }
      types = named;
    }
  } else if (host.schema.isAbstract(type)) {
    host.report(codes.optimisticTypename, node,
      `${where} is a ${type}, which can be ${possible.join(' or ')}: write which one this object is, ` +
      `{ __typename: '${possible[0] ?? type}', ... }, so the runtime knows which objects to change.`, 'missing');
    return undefined;
  }

  // A type without key fields cannot be found on screen: it is a path to the objects
  // inside it that can (a payload: { issue: { id, status } }). Its own fields say nothing.
  if (types.every((name) => !host.keyFieldsOf(name).length)) return pathShape(host, types, written, set, where, ok);

  const keys: Record<string, readonly string[]> = {};
  for (const name of types) {
    const fields = host.keyFieldsOf(name);
    if (!fields.length) {
      host.report(codes.optimisticKey, node,
        `${name} has no key fields (the keyFields config, \`id\` by default), so nothing tells which ${name} on screen this ` +
        `value is for. Write the __typename of a type that has them, or leave ${where} out of the optimistic value.`, 'payload');
      return undefined;
    }
    const missing = fields.filter((key) => !written.has(key));
    // A spread may hold the key fields; it is reported already.
    if (missing.length && ok) {
      ok = false;
      host.report(codes.optimisticKey, node,
        `${where.startsWith('the ') ? `T${where.slice(1)}` : `The ${name} in the optimistic value of ${where}`} has no ${missing.join(', ')}: objects on screen are found by their key ` +
        `fields, so without ${missing.length > 1 ? 'them' : 'it'} the value changes nothing; write ${missing.join(' and ')} in it. ` +
        'An object that is being created has no id yet: show it with insert: { into, value } next to optimistic.', creates ? 'insert-created' : 'key');
    }
    keys[name] = fields;
  }

  const shape: OptimisticShape = { keys };
  // Every type an interface can be (`__typename: subject.__typename`): its own fields are selected on it once.
  const whole = types.length > 1 && types.length === possible.length;
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const own = whole ? host.schema.field(type, name) : undefined;
    const definitions = own ? [{ owner: type, definition: own }] : types.flatMap((owner) => {
      const definition = host.schema.field(owner, name);
      return definition ? [{ owner, definition }] : [];
    });
    const definition = definitions[0]?.definition;
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${type} has no field "${name}", so ${inPatch(where) ? 'a patch' : 'an optimistic value'} cannot show one.`, 'field');
      continue;
    }
    const named = getNamedType(definition.type);
    const composite = isCompositeType(named);
    // A field with arguments, or a list or object of a type without key fields: a value of this
    // object, written whole (a list, a field with arguments) or patched (an object).
    const values = valuesHost(host, where);
    if (values && (definition.args.length ? !composite || keylessType(host, named.name) : composite && keylessType(host, named.name))) {
      const value = valueField(values, entry, name, definitions.map(({ owner, definition }) => ({ owner, definition, set })), where);
      if (value) (shape.values ??= {})[name] = value;
      else ok = false;
      continue;
    }
    if (definition.args.length) {
      ok = false;
      host.report(codes.optimisticArguments, entry.property,
        inPatch(where) || !values
          ? `"${name}" takes arguments, so its value depends on them and cannot be ${inPatch(where) ? 'patched' : 'set optimistically'}. Leave it out: ` +
            (inPatch(where) ? 'the queries that read it are asked again when the mutation returns.' : 'it shows the new value when the mutation returns.')
          : `"${name}" takes arguments and returns ${named.name}, which has key fields: the ${named.name} each set of arguments returns is ` +
            `another object, which an optimistic value cannot pick. Write the ${named.name} itself where the result returns it, ` +
            `{ ${host.keyFieldsOf(named.name).map((key) => `${key}: …`).join(', ')}, ... }, or leave "${name}" out: it shows the new value when ` +
            'the mutation returns. (A field with arguments that returns a scalar or an object without key fields can be written: ' +
            `${name}: value, or ${name}: (args) => value for each set of arguments.)`, 'arguments');
      continue;
    }
    if (composite && isListType(getNullableType(definition.type))) {
      // Written from the list itself (some of its objects, or all in another order): references to
      // objects on screen, which each query shows from its own items of the list.
      const items = host.schema.possibleTypes(named.name);
      const itemKeys = Object.fromEntries(items.map((item) => [item, host.keyFieldsOf(item)]));
      const base = fromList(host, entry.value, name);
      if (base && items.every((item) => itemKeys[item]!.length) && host.carriedAt(base).some((item) => items.includes(item))) {
        for (const { owner } of definitions) {
          const target = owner === set.type ? set : inlineSet(set, owner);
          let selected = target.fields.get(name);
          if (!selected) {
            selected = { key: name, name, args: [], set: createSelectionSet(named.name), cond: null, note: 'in an optimistic value' };
            target.fields.set(name, selected);
          }
          for (const item of items) {
            const at = item === named.name ? selected.set! : inlineSet(selected.set!, item);
            for (const key of [...(host.schema.isAbstract(named.name) ? ['__typename'] : []), ...itemKeys[item]!]) {
              if (!at.fields.has(key)) at.fields.set(key, { key, name: key, args: [], set: undefined, cond: null, note: 'in an optimistic value' });
            }
          }
        }
        (shape.lists ??= {})[name] = itemKeys;
        continue;
      }
      ok = false;
      const keyless = items.filter((item) => !itemKeys[item]!.length);
      if (base && keyless.length) {
        // Written from the list itself, of objects nothing tells apart: by position, another query's
        // list of them (another page, another filter) would take the wrong objects.
        host.report(codes.optimisticList, entry.property,
          `"${name}" is a list of ${named.name}, and ${keyless.join(', ')} has no key fields: each query shows a list written from ` +
          'the list itself from its own objects, found by their key fields, and these cannot be found (by position, a query ' +
          'holding other objects of the list would show the wrong ones). Give the type key fields (keyFields in the config), ' +
          'or leave it out: the list shows what the mutation returns.', 'keyless');
        continue;
      }
      const keyValue = written.get(keys[types[0]!]?.[0] ?? 'id')?.value;
      const owner = keyValue && host.skipOuter(keyValue).kind === k.PropertyAccessExpression
        ? host.text((host.skipOuter(keyValue) as Ast.PropertyAccessExpression).expression)
        : type.charAt(0).toLowerCase() + type.slice(1);
      const item = named.name.charAt(0).toLowerCase() + named.name.slice(1);
      host.report(codes.optimisticList, entry.property,
        `"${name}" is a list of ${named.name}, written here with objects that are not the list's own. To remove or reorder objects ` +
        `already in it, write it from the list itself, like ${owner}.${name}.filter((${item}) => ...) or [...${owner}.${name}].sort(...): ` +
        'each query then shows the list from its own objects. To add an object, insert it next to optimistic: ' +
        `insert: { into: ${owner}.${name}, value: { id: temporaryId(), ... } }. Or leave it out: the list shows what the mutation returns. ` +
        '(A list of scalars can be written: it is replaced whole.)', listRecipe(host, entry.value));
      continue;
    }
    for (const { owner } of definitions) {
      const target = owner === set.type ? set : inlineSet(set, owner);
      let selected = target.fields.get(name);
      if (!selected) {
        selected = { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' };
        target.fields.set(name, selected);
      }
      if (!composite || !alternatives(host, entry.value).nodes.length) continue;
      const nested = objectShape(host, entry.value, named.name, selected.set!, `${where}.${name}`, false, true);
      if (nested) (shape.fields ??= {})[name] = nested;
      else ok = false;
    }
  }
  return ok ? shape : undefined;
}

/**
 * An object of a type without key fields in an optimistic value (a payload, `IssuePayload
 * { issue, errors }`): nothing finds it on screen, so it only leads to the objects inside
 * it that have keys. Those are selected like any other; its own scalar fields cannot be
 * shown, and are an error.
 */
function pathShape(
  host: OptimisticHost,
  types: readonly string[],
  written: ReadonlyMap<string, { property: Ast.Node; value: Ast.Node }>,
  set: SelectionSet,
  where: string,
  ok: boolean,
): OptimisticShape | undefined {
  const k = host.kind;
  const shape: OptimisticShape = { keys: {} };
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definitions = types.flatMap((owner) => {
      const definition = host.schema.field(owner, name);
      return definition ? [{ owner, definition }] : [];
    });
    const definition = definitions[0]?.definition;
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${types.join(' | ')} has no field "${name}", so ${inPatch(where) ? 'a patch' : 'an optimistic value'} cannot show one.`, 'field');
      continue;
    }
    if (definition.args.length) {
      ok = false;
      host.report(codes.optimisticArguments, entry.property,
        `"${name}" takes arguments, so its value depends on them and cannot be ${inPatch(where) ? 'patched' : 'set optimistically'}. Leave it out: ` +
        (inPatch(where) ? 'the queries that read it are asked again when the mutation returns.' : 'it shows the new value when the mutation returns.'), 'arguments');
      continue;
    }
    const named = getNamedType(definition.type);
    // Written as a condition (`c ? { ... } : null`), each arm alone.
    const arms = alternatives(host, entry.value);
    const hidden = arms.nodes.find((arm) => host.skipOuter(arm).kind !== k.ObjectLiteralExpression);
    if (isCompositeType(named) && hidden) {
      // An object of a keyed type, in a variable: its fields are what the mutation selects.
      ok = false;
      host.report(codes.optimisticLiteral, hidden,
        `Write the optimistic value of ${where}.${name} as an object literal with the fields to show, like ` +
        `{ ${name}: { id: ${host.text(hidden)}.id, done: true } }, not "${host.text(hidden)}": the compiler selects every ` +
        'field written in it, so it has to see them.', 'nested-literal');
      continue;
    }
    if (!isCompositeType(named) || !arms.nodes.length) {
      ok = false;
      host.report(codes.optimisticKey, entry.property,
        `${types.join(' | ')} in ${where} has no key fields, so nothing finds it on screen and its own fields ("${name}") cannot ` +
        'be shown: it only leads to the objects inside it that have them. Leave it out, and write the objects with an id, ' +
        `like { ${name === 'issue' ? 'todo' : 'issue'}: { id: issue.id, status: 'DONE' } }.`, 'payload');
      continue;
    }
    if (isListType(getNullableType(definition.type))) {
      ok = false;
      host.report(codes.optimisticList, entry.property,
        `"${name}" is a list of ${named.name}: adding to it, removing from it or reordering it cannot be shown optimistically. ` +
        'Leave it out; use insert: or remove: next to optimistic to change a list while the mutation runs.', 'field');
      continue;
    }
    for (const { owner } of definitions) {
      const target = owner === set.type ? set : inlineSet(set, owner);
      let selected = target.fields.get(name);
      if (!selected) {
        selected = { key: name, name, args: [], set: createSelectionSet(named.name), cond: null, note: 'in an optimistic value' };
        target.fields.set(name, selected);
      }
      const nested = objectShape(host, entry.value, named.name, selected.set!, `${where}.${name}`, false, true);
      if (nested) (shape.fields ??= {})[name] = nested;
      else ok = false;
    }
  }
  return ok ? shape : undefined;
}

/** The host of an optimistic value on a mutation's result, which may write values (not a `patch`). */
function valuesHost(host: OptimisticHost, where: string): ListOptionsHost | undefined {
  return !inPatch(where) && 'valueCheck' in host ? (host as ListOptionsHost) : undefined;
}

/** Whether no type a value of `name` can be has key fields. */
function keylessType(host: OptimisticHost, name: string): boolean {
  const possible = host.schema.possibleTypes(name);
  return possible.length > 0 && possible.every((member) => !host.keyFieldsOf(member).length);
}

/** The strings an expression's type says it is, when it is a union of string literals (`subject.__typename`); undefined for a `string`. */
function literalNames(host: OptimisticHost, node: Ast.Node): string[] | undefined {
  const { TypeFlags } = host.sync;
  const all = members(host, host.typesOf([node])[0]!);
  if (!all.length || !all.every((member) => member.flags & TypeFlags.StringLiteral)) return undefined;
  return [...new Set(all.map((member) => (member as Sync.StringLiteralType).value))].sort();
}

/** What a field of an object written in an optimistic value is: per type of the object, its definition and the set it is selected in. */
interface Owner {
  readonly owner: string;
  readonly definition: GraphQLField<unknown, unknown>;
  readonly set: SelectionSet;
}

/**
 * A field of an object with key fields written as a value (see `OptimisticValue`): a list of a
 * type without key fields, written whole as a list literal (spreads of lists, conditions between
 * them) or `xs.map((x) => ({ ... }))`; an object of such a type, whose written fields are patched;
 * a field with arguments, one value for every set of them, or a function of each set
 * (`reactors: (args) => ({ totalCount })`). Selected like any written field; what the project's
 * queries read below a list or a field with arguments is selected once linked (`whole`), and what
 * is written there is checked against it then (`valueCheck`).
 */
function valueField(
  host: ListOptionsHost,
  entry: { property: Ast.Node; value: Ast.Node },
  name: string,
  owners: readonly Owner[],
  where: string,
  check?: { values: WrittenObject[]; data: { text: string; sources: () => readonly DataSource[] }[]; plain: ValuePlain[] },
): OptimisticValue | undefined {
  const k = host.kind;
  const definition = owners[0]!.definition;
  const named = getNamedType(definition.type);
  const composite = isCompositeType(named);
  const list = isListType(getNullableType(definition.type));
  const args = definition.args.length > 0;
  const at = `${where}.${name}`;
  // An object with arguments is patched like one without, once per set of them (`perSet`).
  const perSet = args && composite && !list;
  const whole = list || (args && !perSet);
  const targets: SelectionSet[] = [];
  for (const { owner, set } of owners) {
    const target = owner === set.type ? set : inlineSet(set, owner);
    let selected = target.fields.get(name);
    if (!selected) target.fields.set(name, (selected = { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' }));
    if (whole) selected.whole = true;
    if (perSet) selected.perSet = true;
    if (selected.set) targets.push(selected.set);
  }
  let written: Ast.Node[] = [entry.value];
  const node = host.skipOuter(entry.value);
  const fn = node.kind === k.ArrowFunction || node.kind === k.FunctionExpression;
  if (fn) {
    const returned = args ? returnedExpressions(host, node as Ast.ArrowFunction) : undefined;
    if (!returned?.length) {
      host.report(codes.optimisticLiteral, entry.value,
        args
          ? `Write the function for "${name}" in ${where} so the compiler sees what it returns: an expression body, ` +
            `(args) => ({ ... }), or return statements with a value, not "${host.text(entry.value).split('\n')[0]}".`
          : `"${name}" takes no arguments, so ${at} is one value, not a function: write the value itself.`, args ? 'literal' : 'nested-literal');
      return undefined;
    }
    written = returned;
  }
  // One value for every set of arguments: right while the project reads the field with one set.
  const own = !check;
  check ??= { values: [], data: [], plain: [] };
  if (args && !fn) check.plain.push({ owners: owners.map((each) => each.owner), field: name, start: host.start(entry.property), end: entry.property.end });
  const out: OptimisticValue = whole ? { whole: true, ...(args ? { args: true } : {}) } : args ? { args: true } : {};
  let ok = true;
  if (composite) {
    for (const value of written) {
      for (const arm of alternatives(host, value).nodes) {
        const items = list ? valueItems(host, arm) : [arm];
        if (!items) {
          ok = false;
          host.report(codes.optimisticList, arm,
            `Write "${name}" in ${where} as a list the compiler can see the items of: a list literal of objects ([{ ... }], ` +
            `spreading lists, ...(c ? [] : [{ ... }])), or ${host.text(arm).length < 40 ? host.text(arm) : 'items'}.map((item) => ({ ... })), ` +
            `not "${host.text(arm)}": a list of ${named.name}, which has no key fields, replaces the list on screen whole, ` +
            `so each item has to have what the queries read of it.`, 'whole');
          continue;
        }
        for (const item of items) {
          const choices = alternatives(host, item);
          if (choices.empty && list) {
            ok = false;
            host.report(codes.optimisticList, item,
              `An item of "${name}" in ${where} cannot be nothing ("${host.text(item)}" may be null, undefined or false): ` +
              'the list would hold it. Leave it out of the list: ...(c ? [{ ... }] : []).', 'whole');
            continue;
          }
          for (const one of choices.nodes) {
            const object = host.skipOuter(one);
            if (object.kind === k.ObjectLiteralExpression) {
              if (whole) {
                const each = valueObject(host, one, named.name, targets, `${at}`, check);
                if (each) check.values.push(each);
                else ok = false;
              } else {
                const part = partObject(host, one, named.name, targets, at, check, perSet);
                if (part) Object.assign(out, part);
                else ok = false;
              }
            } else {
              // Query data: an item of the list on screen (`g`), or the list itself filtered.
              check.data.push({ text: host.text(one), sources: host.dataSources(dataBase(host, one)) });
            }
          }
        }
      }
    }
  }
  if (!ok) return undefined;
  // A field with arguments is checked even with nothing in it to check: a read of it with a variable argument is (TACTIQL1371).
  if (own && (whole || perSet) && (args || check.values.length || check.data.length || check.plain.length)) {
    host.valueCheck!({
      where: /\w+\(\)/.exec(where)?.[0] ?? where,
      path: at.replace(/^.*\w+\(\)\.?/, '') || name,
      field: name,
      parents: [...new Set(owners.flatMap((each) => host.schema.possibleTypes(each.owner)))],
      start: host.start(entry.property),
      end: entry.property.end,
      ...check,
      ...(perSet ? { part: true as const } : {}),
    });
  }
  return out;
}

/** The query data a list or item written in a value is made from: `xs` of `xs.filter(...)`, `[...xs]`. */
function dataBase(host: OptimisticHost, value: Ast.Node): Ast.Node {
  const k = host.kind;
  let node = host.skipOuter(value);
  for (;;) {
    if (node.kind === k.ArrayLiteralExpression) {
      const elements = (node as Ast.ArrayLiteralExpression).elements;
      if (elements.length !== 1 || elements[0]!.kind !== k.SpreadElement) return node;
      node = host.skipOuter((elements[0] as Ast.SpreadElement).expression);
      continue;
    }
    if (node.kind !== k.CallExpression) return node;
    const callee = host.skipOuter((node as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression) return node;
    const method = (callee as Ast.PropertyAccessExpression).name.text;
    if (!['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse'].includes(method)) return node;
    node = host.skipOuter((callee as Ast.PropertyAccessExpression).expression);
  }
}

/**
 * The items of a list written whole in a value: those of a list literal, spreading lists (and
 * conditions between them, `...(c ? [] : [{ ... }])`), what the callback of `xs.map(...)` or
 * `flatMap` returns, or query data (`xs.filter(...)`, the list on screen, which is one item here:
 * its items are what it is). Undefined for anything else.
 */
function valueItems(host: OptimisticHost, value: Ast.Node): Ast.Node[] | undefined {
  const k = host.kind;
  const node = host.skipOuter(value);
  if (node.kind === k.ArrayLiteralExpression) {
    const items: Ast.Node[] = [];
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      if (element.kind !== k.SpreadElement) {
        items.push(element);
        continue;
      }
      for (const arm of alternatives(host, (element as Ast.SpreadElement).expression).nodes) {
        const spread = valueItems(host, arm);
        if (!spread) return undefined;
        items.push(...spread);
      }
    }
    return items;
  }
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    const callee = host.skipOuter(call.expression);
    const method = callee.kind === k.PropertyAccessExpression ? host.nameOfProperty((callee as Ast.PropertyAccessExpression).name) : undefined;
    // Some of the items, or the items in another order: those of the list it is called on.
    if (method && ['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse'].includes(method)) {
      const receiver = (callee as Ast.PropertyAccessExpression).expression;
      const base = dataBase(host, receiver);
      return base.kind === k.PropertyAccessExpression || base.kind === k.Identifier ? [value] : valueItems(host, receiver);
    }
    if (method === 'map' || method === 'flatMap') {
      const fn = call.arguments[0] && host.skipOuter(call.arguments[0]);
      if (!fn || (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression)) return undefined;
      const returned = returnedExpressions(host, fn as Ast.ArrowFunction);
      if (!returned?.length) return undefined;
      if (method === 'map') return returned;
      const items: Ast.Node[] = [];
      for (const each of returned) {
        for (const arm of alternatives(host, each).nodes) {
          const inner = host.skipOuter(arm).kind === k.ArrayLiteralExpression ? valueItems(host, arm) : [arm];
          if (!inner) return undefined;
          items.push(...inner);
        }
      }
      return items;
    }
  }
  // Query data (the list on screen, or a copy of some of it).
  const base = dataBase(host, node);
  return base.kind === k.PropertyAccessExpression || base.kind === k.Identifier ? [value] : undefined;
}

/** The fields of an object literal in a value, by name; a spread or computed name is reported. */
function valueProperties(host: OptimisticHost, node: Ast.ObjectLiteralExpression, where: string): Map<string, { property: Ast.Node; value: Ast.Node }> | undefined {
  const k = host.kind;
  const written = new Map<string, { property: Ast.Node; value: Ast.Node }>();
  let ok = true;
  for (const property of node.properties) {
    if (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) {
      const name = host.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name !== undefined) {
        written.set(name, { property, value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name });
        continue;
      }
    }
    ok = false;
    host.report(codes.optimisticLiteral, property,
      property.kind === k.SpreadAssignment
        ? `Write the fields of ${where} one by one instead of spreading "${host.text((property as Ast.SpreadAssignment).expression)}", like ` +
          '{ content: g.content, viewerHasReacted: true }: the compiler checks each field against what the queries read there, and a ' +
          'spread hides which ones it writes.'
        : `Write each field of ${where} as "name: value": the compiler checks every field written in an optimistic value, so it has to see its name.`, 'spread');
  }
  return ok ? written : undefined;
}

/** The type an object literal in a value is: its own where `type` is one, else the `__typename` it writes as a string literal. */
function valueType(host: OptimisticHost, written: ReadonlyMap<string, { property: Ast.Node; value: Ast.Node }>, node: Ast.Node, type: string, where: string): string | undefined {
  const k = host.kind;
  const possible = host.schema.possibleTypes(type);
  if (!host.schema.isAbstract(type)) return type;
  const typename = written.get('__typename');
  const given = typename && host.skipOuter(typename.value);
  const name = given && (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral) ? (given as Ast.StringLiteral).text : undefined;
  if (name !== undefined && possible.includes(name)) return name;
  host.report(codes.optimisticTypename, typename?.value ?? node,
    `${where} is a ${type}, which can be ${possible.join(' or ')}: write which one this object is as a string literal, ` +
    `{ __typename: '${possible[0] ?? type}', ... }, so the compiler checks its fields and each query shows it as that type.`, typename ? 'literal' : 'missing');
  return undefined;
}

/**
 * An object written whole in a value (an item of a list, what a field with arguments is): each
 * field is selected, and the object is checked once linked against what the queries read there.
 * Its fields may be values themselves: lists and objects written whole, fields with arguments.
 */
function valueObject(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  targets: readonly SelectionSet[],
  where: string,
  check: { values: WrittenObject[]; data: { text: string; sources: () => readonly DataSource[] }[]; plain: ValuePlain[] },
): WrittenObject | undefined {
  const k = host.kind;
  const node = host.skipOuter(value) as Ast.ObjectLiteralExpression;
  const written = valueProperties(host, node, where);
  if (!written) return undefined;
  const concrete = valueType(host, written, node, type, where);
  if (concrete === undefined) return undefined;
  // The type of an item only the compiler knows: the runtime builds it to what a query selects, `__typename` too.
  if (!written.has('__typename')) host.edit(host.start(node) + 1, host.start(node) + 1, ` __typename: ${JSON.stringify(concrete)},`);
  const sets = targets.map((target) => (target.type === concrete ? target : inlineSet(target, concrete)));
  const fields = new Map<string, readonly WrittenObject[]>();
  const data = new Map<string, { text: string; sources: () => readonly DataSource[] }[]>();
  let ok = true;
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definition = host.schema.field(concrete, name);
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${concrete} has no field "${name}", so ${where} cannot have one.`, 'field');
      continue;
    }
    const named = getNamedType(definition.type);
    const composite = isCompositeType(named);
    const list = isListType(getNullableType(definition.type));
    const args = definition.args.length > 0;
    const below: SelectionSet[] = [];
    for (const set of sets) {
      let selected = set.fields.get(name);
      if (!selected) set.fields.set(name, (selected = { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' }));
      if (args || (composite && list)) selected.whole = true;
      if (selected.set) below.push(selected.set);
    }
    let values: Ast.Node[] = [entry.value];
    const given = host.skipOuter(entry.value);
    if (given.kind === k.ArrowFunction || given.kind === k.FunctionExpression) {
      const returned = args ? returnedExpressions(host, given as Ast.ArrowFunction) : undefined;
      if (!returned?.length) {
        ok = false;
        host.report(codes.optimisticLiteral, entry.value,
          args
            ? `Write the function for "${name}" in ${where} so the compiler sees what it returns: an expression body, (args) => ({ ... }).`
            : `"${name}" takes no arguments, so ${where}.${name} is one value, not a function: write the value itself.`, args ? 'literal' : 'nested-literal');
        continue;
      }
      values = returned;
    } else if (args) {
      check.plain.push({ owners: [concrete], field: name, start: host.start(entry.property), end: entry.property.end });
    }
    if (!composite) {
      fields.set(name, []);
      continue;
    }
    const out: WrittenObject[] = [];
    for (const each of values) {
      for (const arm of alternatives(host, each).nodes) {
        const items = list ? valueItems(host, arm) : [arm];
        if (!items) {
          ok = false;
          host.report(codes.optimisticList, arm,
            `Write "${name}" in ${where} as a list the compiler can see the items of: [] for none, a list literal of objects, or ` +
            `xs.map((x) => ({ ... })), not "${host.text(arm)}": each item is checked against what the queries read of it.`, 'whole');
          continue;
        }
        for (const item of items) {
          for (const one of alternatives(host, item).nodes) {
            if (host.skipOuter(one).kind === k.ObjectLiteralExpression) {
              const nested = valueObject(host, one, named.name, below, `${where}.${name}`, check);
              if (nested) out.push(nested);
              else ok = false;
            } else {
              data.set(name, [...data.get(name) ?? [], { text: host.text(one), sources: host.dataSources(dataBase(host, one)) }]);
            }
          }
        }
      }
    }
    fields.set(name, out);
  }
  return ok ? { type: concrete, start: host.start(node), end: node.end, fields, ...(data.size ? { data } : {}) } : undefined;
}

/**
 * An object of a type without key fields under an object with them, patched: its written fields
 * replace what each query shows there, and the rest stays. Its fields may be values themselves
 * (lists written whole, fields with arguments, objects patched) or objects with key fields, which
 * are found on screen like any other.
 */
function partObject(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  targets: readonly SelectionSet[],
  where: string,
  check: { values: WrittenObject[]; data: { text: string; sources: () => readonly DataSource[] }[]; plain: ValuePlain[] },
  perSet = false,
): OptimisticValue | undefined {
  const node = host.skipOuter(value) as Ast.ObjectLiteralExpression;
  const written = valueProperties(host, node, where);
  if (!written) return undefined;
  const concrete = valueType(host, written, node, type, where);
  if (concrete === undefined) return undefined;
  const sets = targets.map((target) => (target.type === concrete ? target : inlineSet(target, concrete)));
  const out: OptimisticValue = {};
  let ok = true;
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definition = host.schema.field(concrete, name);
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${concrete} has no field "${name}", so ${where} cannot have one.`, 'field');
      continue;
    }
    const named = getNamedType(definition.type);
    const composite = isCompositeType(named);
    const owners = sets.map((set) => ({ owner: concrete, definition, set }));
    if (definition.args.length ? !composite || keylessType(host, named.name) : composite && keylessType(host, named.name)) {
      // The check of what a list or a field with arguments has is its own, by the field's path.
      const nested = valueField(host, entry, name, owners, where);
      if (nested) (out.values ??= {})[name] = nested;
      else ok = false;
      continue;
    }
    if (definition.args.length || (composite && isListType(getNullableType(definition.type)))) {
      ok = false;
      host.report(codes.optimisticList, entry.property,
        `"${name}" of ${concrete} in ${where} ${definition.args.length ? 'takes arguments and ' : 'is a list of objects that '}` +
        `returns ${named.name}, which has key fields: write the ${named.name} objects where the result returns them, or leave "${name}" ` +
        'out: it shows the new value when the mutation returns.', 'field');
      continue;
    }
    if (perSet && composite) {
      // Below a field with arguments, written per set of them: an object with key fields is not found on screen there.
      ok = false;
      host.report(codes.optimisticList, entry.property,
        `"${name}" of ${concrete} in ${where} returns ${named.name}, which has key fields, below a field read with arguments: ` +
        `write the ${named.name} object where the result returns it, or leave "${name}" out: it shows the new value when the mutation returns.`, 'field');
      continue;
    }
    for (const set of sets) {
      if (!set.fields.has(name)) set.fields.set(name, { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' });
    }
    if (!composite || !alternatives(host, entry.value).nodes.length) continue;
    // An object with key fields: found on screen like any other.
    for (const set of sets) {
      const nested = objectShape(host, entry.value, named.name, set.fields.get(name)!.set!, `${where}.${name}`, false, true);
      if (nested) (out.fields ??= {})[name] = nested;
      else ok = false;
    }
  }
  return ok ? out : undefined;
}

/**
 * The recipe of TACTIQL1074 for a list of objects written as it is: an object made there is one to insert, an empty list
 * one to leave out (it shows what the mutation returns), anything else copies of objects to write from the list itself.
 */
function listRecipe(host: OptimisticHost, value: Ast.Node): 'from-the-list' | 'insert' | 'field' {
  const k = host.kind;
  const list = host.skipOuter(value);
  if (list.kind !== k.ArrayLiteralExpression) return 'from-the-list';
  const elements = (list as Ast.ArrayLiteralExpression).elements;
  if (!elements.length) return 'field';
  return elements.some((element) => host.skipOuter(element).kind === k.ObjectLiteralExpression) ? 'insert' : 'from-the-list';
}

/**
 * The list `name` an expression is written from, keeping only some of its objects or putting
 * them in another order: `x.name.filter(...)`, `.slice(...)`, `.toSorted(...)`, `.toReversed()`,
 * `[...x.name]`, and `.sort(...)` or `.reverse()` of such a copy (never of the list itself, which
 * is query data). The access `x.name`, or undefined for anything else.
 */
function fromList(host: OptimisticHost, value: Ast.Node, name: string): Ast.Node | undefined {
  const k = host.kind;
  let node = host.skipOuter(value);
  let copy = false;
  for (;;) {
    if (node.kind === k.ArrayLiteralExpression) {
      const elements = (node as Ast.ArrayLiteralExpression).elements;
      if (elements.length !== 1 || elements[0]!.kind !== k.SpreadElement) return undefined;
      node = host.skipOuter((elements[0] as Ast.SpreadElement).expression);
      copy = true;
      continue;
    }
    if (node.kind !== k.CallExpression) break;
    const callee = host.skipOuter((node as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression) return undefined;
    const method = (callee as Ast.PropertyAccessExpression).name.text;
    const receiver = host.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    if (method === 'sort' || method === 'reverse') {
      // In place: only of a copy made in the same expression.
      const inner = receiver;
      const copied = inner.kind === k.ArrayLiteralExpression || (inner.kind === k.CallExpression &&
        ['filter', 'slice', 'toSorted', 'toReversed'].includes((host.skipOuter((inner as Ast.CallExpression).expression) as Ast.PropertyAccessExpression).name?.text ?? ''));
      if (!copied) return undefined;
    } else if (!['filter', 'slice', 'toSorted', 'toReversed'].includes(method)) return undefined;
    node = receiver;
    copy = true;
  }
  return copy && node.kind === k.PropertyAccessExpression && (node as Ast.PropertyAccessExpression).name.text === name ? node : undefined;
}

function inlineSet(set: SelectionSet, type: string): SelectionSet {
  let inline = set.inline.get(type);
  if (!inline) set.inline.set(type, (inline = createSelectionSet(type)));
  return inline;
}

/**
 * For a query's artifact: what it selects under each nullable object field that an
 * optimistic value could fill in while the query has `null` there (an author being
 * assigned), by response path (response keys from the root, lists left out). The
 * runtime only knows a result's shape from its data, and `null` has none: with this,
 * it shows the overlay's object when the overlay has every key the query selects
 * there, and keeps the `null` otherwise.
 *
 * Only fields an optimistic value can write a nested object into: without arguments,
 * on an object type with key fields, of an object type with key fields. Fragments are
 * flattened for that type, and selections under `@include`/`@skip` count as selected,
 * so a shape never has fewer keys than the data could: the runtime then asks the
 * overlay for more, never shows less. A field below whose type is abstract has no one
 * shape: its path is left out.
 *
 * Also, at the path of a list `insert` can add to (lists of objects of the root or of an
 * object with key fields, and a connection's `edges`), what each item selects: the
 * runtime builds the new item to it, also where the list is empty. A list of an interface
 * or union has one per type its items can be, at `path|Type`, and the paths below it start
 * there (`ticket.timeline|AgentReply.attachments`).
 */
export function nullableShapes(
  schema: SchemaModel,
  document: string,
  keyFieldsOf: (type: string) => readonly string[],
): Record<string, NullableShape> | undefined {
  const parsed = parse(document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of parsed.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const operation = parsed.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  const root = schema.schema.getQueryType();
  if (!operation || operation.operation !== 'query' || !root) return undefined;

  const applies = (condition: string | undefined, type: GraphQLObjectType) =>
    !condition || condition === type.name || (schema.isAbstract(condition) && schema.possibleTypes(condition).includes(type.name));
  /** The fields selected on `type` by these selection sets, by response key. */
  const collect = (type: GraphQLObjectType, sets: readonly (SelectionSetNode | undefined)[]) => {
    const fields = new Map<string, FieldNode[]>();
    const visit = (set: SelectionSetNode | undefined, seen: Set<string>) => {
      for (const selection of set?.selections ?? []) {
        if (selection.kind === Kind.FIELD) {
          const key = selection.alias?.value ?? selection.name.value;
          fields.set(key, [...(fields.get(key) ?? []), selection]);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          if (applies(selection.typeCondition?.name.value, type)) visit(selection.selectionSet, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value) && applies(fragment.typeCondition.name.value, type)) {
            visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
          }
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    return fields;
  };
  /**
   * What `nodes` select on an object of `type`. An object of an interface or union is a shape per
   * member, by `|` and its typename (`{ '|User': { ... }, '|Team': { ... } }`): a new object is
   * complete or not by what the query selects on its own member. `abstract`: an edge's node of an
   * interface or union is 0, its shapes are by type (`edges.node|AgentReply`).
   */
  const shapeOf = (type: GraphQLObjectType, nodes: readonly FieldNode[], abstract = false): NullableShape | undefined => {
    const shape: Record<string, 0 | NullableShape> = {};
    for (const [key, fields] of collect(type, nodes.map((node) => node.selectionSet))) {
      const definition = type.getFields()[fields[0]!.name.value];
      const named = definition && getNamedType(definition.type);
      if (!named || !isCompositeType(named) || isListType(getNullableType(definition.type))) shape[key] = 0;
      else if (!isObjectType(named) && abstract) shape[key] = 0;
      else if (!isObjectType(named)) {
        const members = byMember(named.name, fields);
        if (!members) return undefined;
        shape[key] = members;
      } else {
        const nested = shapeOf(named, fields);
        if (!nested) return undefined;
        shape[key] = nested;
      }
    }
    return shape;
  };

  /** What `fields` select on each member of an interface or union, by `|` and its typename. */
  const byMember = (abstract: string, fields: readonly FieldNode[]): NullableShape | undefined => {
    const members: Record<string, NullableShape> = {};
    for (const possible of schema.possibleTypes(abstract)) {
      const object = schema.schema.getType(possible);
      const member = isObjectType(object) ? shapeOf(object, fields) : undefined;
      if (!member) return undefined;
      members[`|${possible}`] = member;
    }
    return Object.keys(members).length ? members : undefined;
  };

  const shapes: Record<string, NullableShape> = {};
  const walk = (type: GraphQLObjectType, sets: readonly (SelectionSetNode | undefined)[], path: string) => {
    const keyed = keyFieldsOf(type.name).length > 0;
    for (const [key, fields] of collect(type, sets)) {
      const definition = type.getFields()[fields[0]!.name.value];
      const named = definition && getNamedType(definition.type);
      if (!named || !isCompositeType(named)) continue;
      const at = path ? `${path}.${key}` : key;
      const list = isListType(getNullableType(definition.type));
      // A connection's items: its `nodes`, or the `node` of each of its `edges`.
      const items = (list && key === 'nodes') || (!list && key === 'node' && /(^|\.)edges$/.test(path));
      if (!isObjectType(named)) {
        // A list of an interface or union insert can add to: what its items select per type they
        // can be (`timeline|AgentReply`, `activity.edges.node|AgentReply`), and the lists below, by those
        // paths; an object of one under an item, the lists below it (`todos.related|User.todos`).
        // A nullable link of a keyed object to one, every member keyed: its shape per member, for an
        // optimistic value that writes an object where the data has null (`todo.related`).
        if (!list && !items && keyed && !definition.args.length && !isNonNullType(definition.type)) {
          const members = schema.possibleTypes(named.name);
          const shape = members.length && members.every((member) => keyFieldsOf(member).length) ? byMember(named.name, fields) : undefined;
          if (shape) shapes[at] = shape;
        }
        // A root field of one, where a feed's later pages read their parent (`node(id:)`, the
        // config's `refetch` field, a path through a union): the lists below each member, as
        // below an item, so an optimistic value is built where such a page has none.
        if ((list && (keyed || !path)) || items || (!list && (keyed || !path))) {
          for (const possible of schema.possibleTypes(named.name)) {
            const object = schema.schema.getType(possible);
            if (!isObjectType(object)) continue;
            // A single object's shape is in its item's (by member): only the lists below it here.
            const shape = list || items ? shapeOf(object, fields) : undefined;
            if (shape) shapes[`${at}|${possible}`] = shape;
            walk(object, fields.map((field) => field.selectionSet), `${at}|${possible}`);
          }
        }
        continue;
      }
      if (keyed && !definition.args.length && !isNonNullType(definition.type) && !isListType(definition.type) && keyFieldsOf(named.name).length) {
        const shape = shapeOf(named, fields);
        if (shape) shapes[at] = shape;
      }
      // The items of a list `insert` can add to (one of the root or of a keyed object, or a
      // connection's edges or nodes): what a new item has to have where the list is still empty.
      if (list && (keyed || !path || items || (key === 'edges' && named.getFields().node))) {
        const shape = shapeOf(named, fields, key === 'edges');
        if (shape) shapes[at] = shape;
      }
      walk(named, fields.map((field) => field.selectionSet), at);
    }
  };
  walk(root, [operation.selectionSet], '');
  return Object.keys(shapes).length ? shapes : undefined;
}

// ---------------------------------------------------------------------------
// remove: and insert:, next to optimistic
// ---------------------------------------------------------------------------

/** What the analysis of a module lends the reading of `remove` and `insert`. */
export interface ListOptionsHost extends OptimisticHost {
  typeAt(node: Ast.Node): Sync.Type;
  /** Schema object typenames a value of the type is (`direct`) or holds (`carried`: lists too). */
  direct(type: Sync.Type): readonly string[];
  carried(type: Sync.Type): readonly string[];
  /** Whether a value of the type is what `startPages()` returned. */
  isFeed(type: Sync.Type): boolean;
  /** Whether `type` is a feed read from its end (`{ previous }`: `PreviousPages`, `LivePreviousFeed`). */
  isPreviousFeed(type: Sync.Type): boolean;
  /** The argument value a literal or a constant expression always is; undefined for anything else. */
  constantArgument(node: Ast.Node, type: GraphQLInputType): ArgValue | undefined;
  /** The response key a read of a field with these arguments gets. */
  responseKey(field: string, args: readonly Argument[]): string;
  start(node: Ast.Node): number;
  /** Rewrites a range of the module (`start === end` inserts). */
  edit(start: number, end: number, text: string): void;
  /** The list read in `into` (the field access, and the whole expression) is not a read: nothing is selected for it. */
  notRead(node: Ast.Node): void;
  /**
   * `insert.into` or `remove.from`: it names where the change goes, so it is not data handed
   * to the mutation, whatever the options are typed as (no runtime types: \`any\`).
   */
  place(node: Ast.Node): void;
  /** Schema data whose key fields the runtime reads: they are selected wherever it comes from. */
  readsKeys(node: Ast.Node): void;
  /**
   * The read is a read like any other (its arguments are hoisted as the query's are):
   * `emit` gets the response key it was given once the module is resolved, or undefined.
   */
  keyOfRead(access: Ast.Node, emit: (key: string | undefined, paths: readonly string[] | undefined, fields?: readonly string[]) => void): void;
  /** The first call in an expression, outside the functions written in it. */
  firstCall(node: Ast.Node): Ast.Node | undefined;
  /** Where a feed comes from, asked once the module is resolved. */
  feedOrigin(node: Ast.Node): () => FeedOrigin;
  /**
   * A list a definition returns (`timeline`, of `const timeline = startQuery(timelineQuery, id)`;
   * `data.messages`; `live.data.value`): where it lands in each operation that fetches it, as the
   * module of the definition and the consumer fragment spread there. Undefined for anything else.
   */
  definitionLists(node: Ast.Node): readonly { file: string; spread: string }[] | undefined;
  /**
   * A name that holds query data at `insert.into` or `remove.from`: the read a `const` was
   * assigned (`issue.labels({ first: 10 })?.nodes` of `const labels = ... ?? []`), and the
   * member a destructuring took of it (`nodes` of `const { nodes } = issue.labels(...) ?? {}`),
   * with the declaration's line; `refused`: why a `let`, a `var` or a parameter is not
   * followed, naming its declaration. Undefined for anything else.
   */
  listLocal(node: Ast.Node): { read: Ast.Node; member?: string; declaration: string } | { refused: string } | undefined;
  /** Where query data comes from, asked once the module is resolved. */
  dataSources(node: Ast.Node): () => readonly DataSource[];
  /** An insert to check against what its list's items read, once the project is linked. */
  insertCheck(check: InsertCheck): void;
  /** `remove: { from: list, value }` of a list read from query data: the list, and the types it takes out of it (`removes`). */
  removeCheck(check: InsertCheck): void;
  /** A field an optimistic value writes whole, to check against what the queries read there once the project is linked. */
  valueCheck?(check: ValueCheck): void;
}

/** A property of an object literal by name, the last one written. */
function propertyOf(host: OptimisticHost, node: Ast.Node, wanted: string): Ast.Node | undefined {
  const k = host.kind;
  let found: Ast.Node | undefined;
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.PropertyAssignment && host.nameOfProperty((property as Ast.PropertyAssignment).name) === wanted) {
      found = (property as Ast.PropertyAssignment).initializer;
    } else if (property.kind === k.ShorthandPropertyAssignment && host.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === wanted) {
      found = (property as Ast.ShorthandPropertyAssignment).name;
    }
  }
  return found;
}

/**
 * Reads `remove` and `insert` in the options of a mutation call: the types they name (for
 * their key fields, in `entities`), and the list `insert.into` names, which is rewritten
 * into what the runtime finds it by: the parent object (or the query root, or the feed),
 * the response key of the field with its arguments, and the type of its items.
 */
export function listOptions(
  host: ListOptionsHost,
  field: GraphQLField<unknown, unknown>,
  options: ReadOptions,
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  /** A subscription's: each event's object goes into the list, or out of the lists (see `eventRemove`). */
  event?: true,
): { removed: string[]; fromFeed: string[]; feeds: (() => FeedOrigin)[] } {
  const where = `${field.name}()`;
  const removed: string[] = [];
  const fromFeed: string[] = [];
  const feeds: (() => FeedOrigin)[] = [];
  if (options.remove && event) eventRemove(host, options.remove, field, entities, removed, fromFeed, feeds);
  else if (options.remove) removeTypes(host, options.remove, where, entities, removed, fromFeed, feeds);
  if (options.insert) insertTarget(host, options.insert, where, entities, event && field.type);
  return { removed, fromFeed, feeds };
}

/**
 * Where each event of a subscription that returns `type` has its object of type `element`: the
 * event itself (''), or a field of its payload that is not a list (`reply` of `{ reply, thread }`),
 * the first one. Undefined where it has none.
 */
export function eventObjectField(schema: SchemaModel, type: GraphQLOutputType, element: string): string | undefined {
  if (isListType(getNullableType(type))) return undefined;
  const members = schema.possibleTypes(element);
  const fits = (name: string) => name === element || (schema.possibleTypes(name).length > 0 && schema.possibleTypes(name).every((member) => members.includes(member)));
  const named = getNamedType(type);
  if (fits(named.name)) return '';
  if (!isObjectType(named)) return undefined;
  return Object.values(named.getFields()).find((child) => !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name))?.name;
}

/** Why a type has no key, as a message says it: the config's `keys`, or the key fields it lacks. */
function noKey(host: OptimisticHost, type: string): string {
  return host.keyless?.(type) ? `the config says ${type} has none (keys: { ${type}: null })` : `${type} has no key fields (the keyFields config, \`id\` by default)`;
}

/** The types an event of `type` is or has (not in a list) that the config's `keys` gives no key. */
function keylessIn(host: OptimisticHost, type: GraphQLOutputType): string[] {
  if (isListType(getNullableType(type)) || !host.keyless) return [];
  const named = getNamedType(type);
  const names = [named.name, ...(isObjectType(named) ? Object.values(named.getFields()).filter((child) => !isListType(getNullableType(child.type))).map((child) => getNamedType(child.type).name) : [])];
  return [...new Set(names.flatMap((name) => host.schema.possibleTypes(name).length ? host.schema.possibleTypes(name) : [name]))].filter((name) => host.keyless!(name));
}

/** The keyed object types each event of a subscription that returns `type` is, or has in its payload (not in a list). */
function eventObjectTypes(host: OptimisticHost, type: GraphQLOutputType): string[] {
  if (isListType(getNullableType(type))) return [];
  const keyedAll = (name: string) => {
    const members = host.schema.possibleTypes(name);
    return members.length > 0 && members.every((member) => host.keyFieldsOf(member).length > 0) ? members : undefined;
  };
  const named = getNamedType(type);
  const own = keyedAll(named.name);
  if (own) return [...own];
  if (!isObjectType(named)) return [];
  for (const child of Object.values(named.getFields())) {
    if (isListType(getNullableType(child.type))) continue;
    const members = keyedAll(getNamedType(child.type).name);
    if (members) return [...members];
  }
  return [];
}

/**
 * `remove` of a subscription: `true` takes each event's object out of every list on screen,
 * `'Reply'` the Reply whose ID the event is, `{ from: feed }` the event's object out of that
 * feed only. The types it takes out, with their key fields.
 */
function eventRemove(host: ListOptionsHost, value: Ast.Node, field: GraphQLField<unknown, unknown>, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, removed: string[], fromFeed: string[], feeds: (() => FeedOrigin)[]): void {
  const k = host.kind;
  const node = host.skipOuter(value);
  const where = `${field.name}()`;
  const objects = eventObjectTypes(host, field.type);
  const returns = String(field.type);
  if (node.kind === k.TrueKeyword || (node.kind === k.ObjectLiteralExpression && propertyOf(host, node, 'from'))) {
    const from = node.kind === k.ObjectLiteralExpression ? propertyOf(host, node, 'from') : undefined;
    if (!objects.length) {
      const keyless = keylessIn(host, field.type);
      host.report(codes.eventObject, value,
        `Each ${where} event is ${returns}, with no object with key fields in it (nor in a field of it that is not a list)` +
        `${keyless.length ? `: ${keyless.map((type) => noKey(host, type)).join(', ')}` : ''}, so ` +
        `remove: ${host.text(value)} has nothing to take out of the lists. Where each event is the ID of what was deleted, write the name of the type it is the ID of (remove: '<type>').`, 'event-remove');
      return;
    }
    if (from) {
      host.place(from);
      if (!host.isFeed(host.typeAt(host.skipOuter(from)))) {
        // A list read from query data: each event's object leaves that list only.
        const found = readList(host, from, where, 'remove', entities);
        if (!found) return;
        const types = objects.filter((type) => keyed(host, entities, type));
        if (found.check) host.removeCheck(Object.assign(found.check, { removes: types }));
        return;
      }
      const element = feedTarget(host, from, where, 'remove');
      if (!element) return;
      feeds.push(host.feedOrigin(from));
      for (const type of objects) if (keyed(host, entities, type) && !fromFeed.includes(type)) fromFeed.push(type);
      return;
    }
    for (const type of objects) if (keyed(host, entities, type) && !removed.includes(type)) removed.push(type);
    return;
  }
  const name = node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral ? (node as Ast.StringLiteral).text : undefined;
  if (name === undefined) {
    host.report(codes.eventObject, value,
      `remove of ${where} is true (each event's object leaves every list on screen), the type whose ID each event is ('Reply'), ` +
      `or { from: feed } (the event's object leaves that feed only), written in the call: not "${host.text(value)}".`, 'event-remove');
    return;
  }
  const keys = isObjectType(host.schema.schema.getType(name)) ? host.keyFieldsOf(name) : [];
  const key = keys.length === 1 ? host.schema.field(name, keys[0]!) : undefined;
  // The event is the ID: of the key field's type (an ID, or the Int a numeric key is).
  const isId = !!key && !isListType(getNullableType(field.type)) && getNamedType(field.type).name === getNamedType(key.type).name;
  if (!isId) {
    host.report(codes.eventObject, value,
      !key
        ? `remove: '${name}' takes each event of ${where} as the ID of the ${name} to remove: ${keys.length ? `${name} has ${keys.length} key fields (${keys.join(', ')}), not one` : host.keyless?.(name) ? noKey(host, name) : `${name} is not an object type with key fields`}. ` +
            (host.keyless?.(name) ? `Refetch the lists on each event (refetch: ['${name}']), or give ${name} key fields in keys.` : 'Return the removed object from the subscription and write remove: true.')
        : `remove: '${name}' takes each event as the ID of the ${name} to remove, ${/^[AEIOU]/.test(getNamedType(key.type).name) ? 'an' : 'a'} ${getNamedType(key.type).name} as its ${keys[0]} is, but each ${where} event is ${returns}. ` +
            (objects.length ? `Write remove: true to remove the ${objects.join(' or ')} the event is (or has).` : `Subscribe to a field that returns the ${name}'s ${keys[0]}.`), 'event-remove');
    return;
  }
  if (keyed(host, entities, name) && !removed.includes(name)) removed.push(name);
}

function keyed(host: OptimisticHost, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, type: string): boolean {
  const keys = host.keyFieldsOf(type);
  if (!keys.length) return false;
  entities[type] ??= { keys, fields: [] };
  return true;
}

/**
 * `remove: comment`, `remove: [a, b]`, `remove: { __typename: 'Comment', id }`: the types removed, with their key fields;
 * `remove: { from: feed, value }`: the types removed from that feed only, in `fromFeed`.
 */
function removeTypes(host: ListOptionsHost, value: Ast.Node, where: string, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, removed: string[], fromFeed: string[], feeds: (() => FeedOrigin)[]): void {
  const k = host.kind;
  const node = host.skipOuter(value);
  // `remove: { from: feed, value }`: the objects leave that feed only.
  const from = node.kind === k.ObjectLiteralExpression && !propertyOf(host, node, '__typename') ? propertyOf(host, node, 'from') : undefined;
  if (from) {
    const objects = propertyOf(host, node, 'value');
    host.place(from);
    if (!host.isFeed(host.typeAt(host.skipOuter(from)))) {
      // A list read from query data (`issue.labels({ first: 10 })`, its `nodes` or `edges`): the objects leave that list only.
      const found = readList(host, from, where, 'remove', entities);
      if (!found) return;
      const types: string[] = [];
      if (objects) removeTypes(host, objects, where, entities, types, types, feeds);
      if (found.check) host.removeCheck(Object.assign(found.check, { removes: types }));
      return;
    }
    if (!feedTarget(host, from, where, 'remove')) return;
    // Which feed: its startPages() calls, once the project is linked (`tactiql print` asks that feed alone).
    feeds.push(host.feedOrigin(from));
    if (objects) removeTypes(host, objects, where, entities, fromFeed, fromFeed, feeds);
    return;
  }
  const items = node.kind === k.ArrayLiteralExpression ? [...(node as Ast.ArrayLiteralExpression).elements] : [value];
  for (const item of items) {
    const each = host.skipOuter(item.kind === k.SpreadElement ? (item as Ast.SpreadElement).expression : item);
    let types: readonly string[];
    if (each.kind === k.ObjectLiteralExpression) {
      const typename = propertyOf(host, each, '__typename');
      const given = typename && host.skipOuter(typename);
      const name = given && (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral) ? (given as Ast.StringLiteral).text : undefined;
      types = name !== undefined && isObjectType(host.schema.schema.getType(name)) ? [name] : [];
      const missing = types.flatMap((type) => host.keyFieldsOf(type).filter((key) => !propertyOf(host, each, key)));
      if (types.length && missing.length) {
        host.report(codes.removeTarget, item,
          `The ${types[0]} removed by ${where} has no ${missing.join(', ')}: lists on screen find it by its key fields. Write ` +
          `{ __typename: '${types[0]}', ${missing.map((key) => `${key}: ...`).join(', ')} }, or pass the object read from query data.`, 'key');
        continue;
      }
    } else {
      types = host.carried(host.typeAt(each)).filter((type) => isObjectType(host.schema.schema.getType(type)));
      if (types.length) host.readsKeys(each);
    }
    if (!types.length) {
      // `{ id: todo.id }`: the key of query data at hand, whose object can be passed; `{ id }` alone names no type.
      const fromData = each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.some((property) => {
        const value = property.kind === k.PropertyAssignment ? host.skipOuter((property as Ast.PropertyAssignment).initializer) : undefined;
        return value?.kind === k.PropertyAccessExpression && host.carried(host.typeAt((value as Ast.PropertyAccessExpression).expression)).length > 0;
      });
      host.report(codes.removeTarget, item,
        `Cannot tell which object "${host.text(item)}" removed by ${where} is: pass an object read from query data, or write ` +
        "its type and key fields, { __typename: 'Comment', id: comment.id }.", fromData ? 'object' : 'typename-and-id');
      continue;
    }
    const keyless = types.filter((type) => !keyed(host, entities, type));
    for (const type of types) if (!keyless.includes(type) && !removed.includes(type)) removed.push(type);
    if (keyless.length) {
      host.report(codes.removeTarget, item,
        `${keyless.join(', ')} ${keyless.length > 1 ? 'have' : 'has'} no key fields (the keyFields config, \`id\` by default), so ` +
        `nothing finds ${keyless.length > 1 ? 'them' : 'it'} in the lists on screen: ${where} cannot remove it while it runs. Leave remove out; ` +
        'the lists refresh when the mutation returns.', 'keyless');
    }
  }
}

/** The connection type a list type is the `edges` of: `{ edges: [Edge] }` whose edges have a `node`. */
/** A connection: its `edges { node }` (the edge's typename too), or only its `nodes`; the type of the nodes. */
function connectionOf(host: OptimisticHost, type: string): { edge: string | undefined; node: string } | undefined {
  const object = host.schema.schema.getType(type);
  if (!isObjectType(object)) return undefined;
  const { edges, nodes } = object.getFields();
  if (edges && isListType(getNullableType(edges.type))) {
    const edge = getNamedType(edges.type);
    if (!isObjectType(edge)) return undefined;
    const node = edge.getFields().node;
    const named = node && getNamedType(node.type);
    return named && isCompositeType(named) && !isListType(getNullableType(node.type)) ? { edge: edge.name, node: named.name } : undefined;
  }
  const named = nodes && isListType(getNullableType(nodes.type)) ? getNamedType(nodes.type) : undefined;
  return named && isCompositeType(named) ? { edge: undefined, node: named.name } : undefined;
}

/**
 * The interface or union a page's list of objects of several types is of (a feed of `search`
 * results, `Todo | User`): the one whose members are those types, else the smallest that has
 * them all. Undefined where none has them, or two as small do.
 */
function abstractOf(host: OptimisticHost, types: readonly string[]): string | undefined {
  if (types.length < 2 || types.some((type) => !isObjectType(host.schema.schema.getType(type)))) return undefined;
  const candidates = Object.values(host.schema.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__') && host.schema.isAbstract(type.name))
    .map((type) => ({ name: type.name, members: host.schema.possibleTypes(type.name) }))
    .filter((candidate) => types.every((type) => candidate.members.includes(type)))
    .sort((a, b) => a.members.length - b.members.length);
  return candidates[0] && candidates[0].members.length !== candidates[1]?.members.length ? candidates[0].name : undefined;
}

const LIST_HELP =
  'Name the list where it is read from query data: a field of an object with key fields (into: todo.comments({ first: 20 })), ' +
  'of the query root (into: query.todos({ limit: 10 })), what startPages() returned (into: feed), or a list a definition ' +
  'returns, as startQuery(), api.live() or a member of what they return hand it out (into: timeline, where ' +
  'timeline = startQuery(timelineQuery, id); into: data.messages; into: current.data.value)';

/**
 * What `startPages()` returned, named by `insert.into` or `remove.from`: rewritten into what
 * the runtime finds its lists by (`{ feed, type, edge }`). The type of its items, or
 * undefined when it is reported.
 */
function feedTarget(host: ListOptionsHost, named: Ast.Node, where: string, option: 'insert' | 'remove'): string | undefined {
  const target = host.skipOuter(named);
  const json = JSON.stringify;
  const verb = option === 'insert' ? 'insert into' : 'remove from';
  const code = option === 'insert' ? codes.insertTarget : codes.removeTarget;
  if (!host.isFeed(host.typeAt(target))) {
    host.report(code, named,
      `"${host.text(named)}" is not what startPages() returned, so ${where} cannot ${verb} it: remove: { from: feed, value } names a feed; ` +
        'to hide the object from every list, write remove: value.', option === 'insert' ? 'derived' : 'feed');
    return undefined;
  }
  const carried = host.carried(host.typeAt(target)).filter((type) => host.schema.schema.getType(type));
  const connection = carried.length === 1 ? connectionOf(host, carried[0]!) : undefined;
  const element = connection?.node ?? (carried.length === 1 ? carried[0] : abstractOf(host, carried));
  if (!element) {
    host.report(code, named,
      `The pages of "${host.text(named)}" are not one list of objects of one type, so ${where} cannot ${verb} them. ${LIST_HELP}.`, option === 'insert' ? 'derived' : 'feed');
    return undefined;
  }
  host.notRead(target);
  host.edit(host.start(target), host.start(target), '{ feed: ');
  host.edit(target.end, target.end, `, type: ${json(element)}${connection?.edge ? `, edge: ${json(connection.edge)}` : ''} }`);
  return element;
}

function insertTarget(host: ListOptionsHost, insert: Ast.Node, where: string, entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>, event?: GraphQLOutputType): void {
  const k = host.kind;
  const node = host.skipOuter(insert);
  if (node.kind !== k.ObjectLiteralExpression) {
    host.report(codes.insertTarget, insert,
      `Write the insert option of ${where} as an object literal in the call, { into: todo.comments({ first: 20 }), value: { ... } }, ` +
      `not "${host.text(insert)}": the compiler resolves the list it names when it compiles the call.`, 'literal');
    return;
  }
  const into = propertyOf(host, node, 'into');
  const value = event ? undefined : propertyOf(host, node, 'value');
  if (!into) return; // the type checker says it is missing
  /** For a subscription: where each event has the list's object, or undefined where it has none (reported). */
  const eventOf = (element: string): InsertCheck['event'] | undefined => {
    if (!event) return undefined;
    const field = eventObjectField(host.schema, event, element);
    if (field === undefined) {
      host.report(codes.eventObject, into,
        `Each ${where} event is ${String(event)}, with no ${element} in it (nor in a field of it that is not a list) to go into ` +
        `"${host.text(into)}", a list of ${element}. Insert into a list of what the event is, or subscribe to a field that returns a ${element}.`, 'event-type');
      return undefined;
    }
    // The row is told from the list's rows (the poster's own, a refetch's) by its key: a type without one cannot go in.
    const members = host.schema.possibleTypes(element).length ? host.schema.possibleTypes(element) : [element];
    const keyless = members.filter((member) => !host.keyFieldsOf(member).length);
    if (keyless.length) {
      host.report(codes.eventObject, into,
        `Each ${where} event goes into "${host.text(into)}" as its own row, told from the rows the list has by its key, and ` +
        `${keyless.map((type) => noKey(host, type)).join(', ')}: an event the list already has (the row a mutation posted, a refetch's) would show twice. ` +
        `Leave insert out and refetch the list on each event (refetch: ['${element}']), or give ${keyless.join(' and ')} key fields.`, 'event-key');
      return undefined;
    }
    keyed(host, entities, element);
    for (const member of host.schema.possibleTypes(element)) keyed(host, entities, member);
    return { field: field || undefined };
  };
  // `at` as the runtime reads it: 'start' where it is left out; undefined where it is not a literal.
  const atNode = propertyOf(host, node, 'at');
  const atValue = atNode && host.skipOuter(atNode);
  const place = !atNode ? 'start' as const
    : atValue && (atValue.kind === k.StringLiteral || atValue.kind === k.NoSubstitutionTemplateLiteral) && ['start', 'end'].includes((atValue as Ast.StringLiteral).text)
      ? (atValue as Ast.StringLiteral).text as 'start' | 'end'
      : undefined;
  host.place(into);
  const target = host.skipOuter(into);
  const json = JSON.stringify;
  let element: string | undefined;

  let check: { -readonly [K in keyof InsertCheck]: InsertCheck[K] } | undefined;
  if (host.isFeed(host.typeAt(target))) {
    // A feed: the runtime finds the list in its first or last page.
    element = feedTarget(host, into, where, 'insert');
    if (!element) return;
    if (host.isPreviousFeed(host.typeAt(target)) && !propertyOf(host, node, 'at')) {
      // Its start is the oldest item loaded, its end the newest: no default fits both a message sent and one found.
      host.report(codes.insertAt, into,
        `"${host.text(into)}" is a feed read from its end ({ previous }), so the insert of ${where} names the end it goes to: ` +
        `at: 'end' for a new item (a message sent shows at once, after the newest, and asks the feed nothing again), or ` +
        `at: 'start' for one before the oldest (it shows once hasPrevious is false).`, 'name-end');
      return;
    }
    const source = into.getSourceFile();
    const each = event && eventOf(element);
    if (event && !each) return;
    check = {
      where, into: host.text(into), field: '', type: element, parents: [], feed: host.feedOrigin(target), at: { start: into.getStart(source), end: into.end }, place,
      ...(host.isPreviousFeed(host.typeAt(target)) ? { previous: true as const } : {}), values: [], ...(each ? { event: each } : {}),
    };
  } else {
    // A list read from query data: the value is checked against it, and a subscription's events selected for it.
    const found = readList(host, into, where, 'insert', entities, (element) => {
      const each = event && eventOf(element);
      if (event && !each) return false;
      return { place, ...(each ? { event: each } : {}) };
    });
    if (!found) return;
    element = found.element;
    check = found.check;
    if (!check) {
      // Arguments the compiler cannot pair with the query's (reported): the value is checked all the same.
      if (value) insertValue(host, value, element, where, entities);
      return;
    }
  }

  // A subscription's: its events are the values, whose reads are merged into what it selects once the project is linked.
  if (event && check) host.insertCheck(check);
  if (!value) return;
  const written = insertValue(host, value, element, where, entities);
  // `edge`: the fields of the edge's own, as an object literal; its node is the value and its cursor the neighbour's.
  const edgeNode = propertyOf(host, node, 'edge');
  let edge: InsertCheck['edge'];
  if (edgeNode) {
    const literal = host.skipOuter(edgeNode);
    const fields: string[] = [];
    let ok = literal.kind === k.ObjectLiteralExpression;
    for (const property of ok ? (literal as Ast.ObjectLiteralExpression).properties : []) {
      const field = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
        ? host.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
      if (field === undefined) ok = false;
      else fields.push(field);
    }
    const own = fields.filter((field) => field === 'node' || field === 'cursor');
    if (!ok) {
      host.report(codes.insertValue, edgeNode,
        `Write insert.edge of ${where} as an object literal of the edge's fields, like { starredAt: new Date().toISOString() }, not "${host.text(edgeNode)}": ` +
        'the compiler checks it has every field the list\'s edges are read with.', 'literal');
      return;
    }
    if (own.length) {
      host.report(codes.insertValue, edgeNode,
        `insert.edge of ${where} gives ${own.map((field) => `"${field}"`).join(' and ')}, which the edge has already: its node is the value, and its cursor ` +
        'is its neighbour\'s until the server answers. Leave them out of edge: it gives the fields of the edge\'s own (starredAt).', 'edge');
      return;
    }
    edge = { fields, text: host.text(edgeNode) };
  }
  // Query data in every arm: the server's object already, which no result has to replace (see `InsertCheck.existing`).
  const existing = !!written?.length && written.every((each) => each.whole);
  if (existing) host.edit(value.end, value.end, ', existing: true');
  // Reported where it is wrong: what it writes is checked against the list only once it is right.
  if (written && check) host.insertCheck(Object.assign(check, { values: written }, existing ? { existing: true as const } : {}, edge ? { edge } : {}));
}

/** What `readList` found: the type of the list's items, and the list to check the value against (none where it is reported). */
interface ReadList {
  readonly element: string;
  readonly check?: { -readonly [K in keyof InsertCheck]: InsertCheck[K] } | undefined;
}

/**
 * A list read from query data, named by `insert.into` or `remove.from`: a field of an object
 * with key fields or of the query root, with its arguments (a connection, or the connection's
 * `nodes` or `edges`, is found by the field that is the connection: its own types have no key,
 * and need none), or a list a definition returns, as it was handed out. Rewritten into what
 * the runtime finds the list by (`{ parent, key, type, edge }`, `{ list, type, edge }`).
 * `admit`: what the caller adds to the check once the type of the items is known (false:
 * reported there, nothing is rewritten). Undefined where it is reported.
 */
function readList(
  host: ListOptionsHost,
  into: Ast.Node,
  where: string,
  option: 'insert' | 'remove',
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  admit: (element: string) => Partial<InsertCheck> | false = () => ({}),
): ReadList | undefined {
  const k = host.kind;
  const json = JSON.stringify;
  const code = option === 'insert' ? codes.insertTarget : codes.removeTarget;
  const verb = option === 'insert' ? 'insert into' : 'remove from';
  const named = option === 'insert' ? 'insert.into' : 'remove.from';
  // `remove: { from }` has its recipes: a list the compiler cannot find, or no list, hides the object from every list instead.
  // (Both codes have `keyless`; the other recipes are each code's own, which the type of `code` cannot tell apart.)
  const recipe = (insert: 'derived' | 'field' | 'keyless') => (option === 'insert' ? insert : insert === 'keyless' ? 'keyless' : 'feed') as 'keyless';
  /** Where the list read ends: `.nodes` or `.edges` after the connection is rewritten with it. */
  const outer = host.skipOuter(into);
  let target = outer;
  const accessOf = (node: Ast.Node) => {
    let access: Ast.PropertyAccessExpression | undefined;
    let call: Ast.CallExpression | undefined;
    if (node.kind === k.CallExpression) {
      call = node as Ast.CallExpression;
      const callee = host.skipOuter(call.expression);
      if (callee.kind === k.PropertyAccessExpression) access = callee as Ast.PropertyAccessExpression;
    } else if (node.kind === k.PropertyAccessExpression) {
      access = node as Ast.PropertyAccessExpression;
    }
    const receiver = access?.expression;
    const name = access && host.nameOfProperty(access.name);
    const parents = receiver ? host.direct(host.typeAt(receiver)) : [];
    const definition = name === undefined ? undefined : parents.length ? host.schema.field(parents[0]!, name) : undefined;
    return { access, call, receiver, name, parents, definition };
  };
  let read = accessOf(target);
  /** A field of the schema read on its receiver, as the list has to be. */
  const isField = (each: ReturnType<typeof accessOf>) =>
    !!each.access && !!each.receiver && each.name !== undefined && !!each.definition && each.parents.every((parent) => !!host.schema.field(parent, each.name!));
  // A connection's `nodes` or `edges` (GitHub's `issue.labels({ first: 10 })?.nodes`): the list is the connection's field.
  const connectionField = (outerRead: ReturnType<typeof accessOf>, at: Ast.Node, own: boolean) => {
    if (!(outerRead.receiver && (outerRead.name === 'nodes' || outerRead.name === 'edges') && outerRead.parents.length === 1 && connectionOf(host, outerRead.parents[0]!))) return undefined;
    const inner = host.skipOuter(outerRead.receiver);
    const field = accessOf(inner);
    const type = field.definition && getNamedType(field.definition.type);
    if (!(field.definition && type?.name === outerRead.parents[0] && !isListType(getNullableType(field.definition.type)))) return undefined;
    if (own) host.notRead(at);
    return { inner, field };
  };
  // A const that holds the read (`const labels = issue.labels({ first: 10 })?.nodes ?? []`, `const { nodes } = issue.labels(...) ?? {}`):
  // its read stands for it, and the name is rewritten whole, the declaration a read like any other.
  const local = read.access ? undefined : host.listLocal(outer);
  if (local && 'refused' in local) {
    host.report(code, into, `"${host.text(into)}" is not a list the compiler can follow, so ${where} cannot ${verb} it: ${local.refused}`, recipe('derived'));
    return undefined;
  }
  let held: { declaration: string; read: string } | undefined;
  if (local) {
    let candidate = accessOf(local.read);
    let at: Ast.Node = local.read;
    if (local.member === undefined) {
      const redirected = connectionField(candidate, at, false);
      if (redirected) ({ inner: at, field: candidate } = redirected);
    } else {
      // A member of the connection it holds: its nodes or edges, nothing else.
      const type = candidate.definition && getNamedType(candidate.definition.type);
      const connected = type && !isListType(getNullableType(candidate.definition!.type)) && connectionOf(host, type.name);
      if (!connected || (local.member !== 'nodes' && local.member !== 'edges')) candidate = accessOf(outer);
    }
    if (isField(candidate)) {
      target = at;
      read = candidate;
      held = { declaration: local.declaration, read: host.text(local.read) };
    }
  }
  if (!held) {
    const redirected = connectionField(read, target, true);
    if (redirected) {
      target = redirected.inner;
      read = redirected.field;
    }
  }
  const { access, call, receiver, name, parents, definition } = read;
  if (!isField(read) || !access || !receiver || name === undefined || !definition) {
    // A list a definition returns, as it was handed out: the runtime finds where it shows.
    const lists = host.definitionLists(target);
    if (!lists) {
      host.report(code, into,
        `"${host.text(into)}" is not a list the compiler can find on screen, so ${where} cannot ${verb} it: it is not read ` +
        `from query data where it is named, and no definition returns it as it is (a list made in the code, like ` +
        `feed.pages.flatMap(...), a filtered or sorted copy, or a fallback such as ?? [] written here, is in no query). ` +
        (option === 'insert' ? `${LIST_HELP}.` : 'Name the list where it is read from query data (from: issue.labels({ first: 10 })), what startPages() returned (from: feed), or hide the object from every list: remove: value.'),
        recipe('derived'));
      return undefined;
    }
    const carried = host.carried(host.typeAt(target)).filter((type) => host.schema.schema.getType(type));
    const connection = carried.length === 1 ? connectionOf(host, carried[0]!) : undefined;
    const element = connection?.node ?? (carried.length === 1 && isCompositeType(host.schema.schema.getType(carried[0]!)) ? carried[0] : undefined);
    if (!element) {
      host.report(code, into,
        `"${host.text(into)}" is not one list of objects of one type (it holds ${carried.join(' | ') || 'no schema type'}), so ${where} cannot ${verb} it. ${LIST_HELP}.`, recipe('derived'));
      return undefined;
    }
    const added = admit(element);
    if (!added) return undefined;
    host.edit(host.start(target), host.start(target), '{ list: ');
    host.edit(target.end, target.end, `, type: ${json(element)}${connection?.edge ? `, edge: ${json(connection.edge)}` : ''} }`);
    return { element, check: { where, into: host.text(into), field: '', type: element, parents: [], definition: lists, values: [], ...added } };
  }
  const type = getNamedType(definition.type);
  const list = isListType(getNullableType(definition.type));
  const connection = !list ? connectionOf(host, type.name) : undefined;
  const element = list && isCompositeType(type) ? type.name : connection?.node;
  const root = parents.length === 1 && parents[0] === host.schema.queryType;
  const keyless = root ? [] : parents.filter((parent) => !keyed(host, entities, parent));
  if (!element || keyless.length) {
    host.report(code, into,
      !element
        ? `"${name}" of ${parents.join(' | ')} is ${String(definition.type)}, not a list of objects or a connection, so ${where} cannot ${verb} it. ${LIST_HELP}.`
        : `The list "${host.text(into)}" belongs to ${keyless.length > 1 ? 'objects' : `${/^[AEIOU]/.test(keyless[0]!) ? 'an' : 'a'} ${keyless[0]}`}, and ${keyless.map((each) => noKey(host, each)).join('; ')}: ` +
          `the lists of "${name}" on screen cannot be told apart from those of other ${keyless.join(', ')} objects, so ${where} cannot ${verb} it. ` +
          (option === 'insert' ? 'Leave insert out: the list refreshes when the mutation returns.' : 'Hide the object from every list instead (remove: value), or leave remove out: the list refreshes when the mutation returns.'),
      !element ? recipe('field') : recipe('keyless'));
    return undefined;
  }
  const added = admit(element);
  if (!added) return undefined;
  const check: NonNullable<ReadList['check']> = {
    where, into: host.text(into), field: name, type: element, parents: root ? [host.schema.queryType!] : parents, at: { start: into.getStart(into.getSourceFile()), end: into.end }, values: [], ...added,
    held: host.dataSources(receiver),
  };
  // The arguments as the read prints them, so the response key is the one the queries use.
  const args: Argument[] = [];
  let constant = true;
  const literal = call?.arguments[0] && host.skipOuter(call.arguments[0]);
  if (literal && !(literal.kind === k.Identifier && (literal as Ast.Identifier).text === 'undefined')) {
    if (literal.kind !== k.ObjectLiteralExpression) constant = false;
    else {
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const argName = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
          ? host.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
        const argValue = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        const argument = argName === undefined ? undefined : definition.args.find((arg) => arg.name === argName);
        if (argName !== undefined && !argument) continue; // the type checker reports unknown arguments
        const value = argument && argValue ? host.constantArgument(argValue, argument.type) : undefined;
        if (argName === 'first') check.first = value?.kind === 'constant' && /^\d+$/.test(value.text) ? Number(value.text) : true;
        if (!value) constant = false;
        else args.push({ name: argName!, value });
      }
    }
  }
  const emit = (key: string, paths?: readonly string[], argumentPaths?: readonly string[]) => {
    check.key = key;
    const fields = `, key: ${json(key)}, type: ${json(element)}${connection?.edge ? `, edge: ${json(connection.edge)}` : ''}`;
    const argument = (paths || argumentPaths) && call?.arguments[0];
    // The runtime reads the values of the variables at `paths` from the argument, or for a
    // list a fragment reads, the values at `fields`, which it compares with the field's
    // arguments in each query's document.
    const where = paths ? `, paths: ${json(paths)}` : `, fields: ${json(argumentPaths)}`;
    // A const that holds the read: the name, whole, by the holder it was read on (a name, checked below).
    if (held) host.edit(host.start(outer), outer.end, root ? `{ parent: null${fields} }` : `{ parent: ${host.text(receiver)}${fields} }`);
    // Through the end of the read: `?.nodes` after the connection goes with it.
    else if (root) {
      if (!argument) host.edit(host.start(target), outer.end, `{ parent: null${fields} }`);
      else {
        // The argument stays where it is, with what is compiled inside it.
        host.edit(host.start(target), host.start(argument), `{ parent: null${fields}${where}, args: `);
        host.edit(argument.end, outer.end, ' }');
      }
    } else {
      host.edit(host.start(target), host.start(target), '{ parent: ');
      if (!argument) host.edit(receiver.end, outer.end, `${fields} }`);
      else {
        host.edit(receiver.end, host.start(argument), `${fields}${where}, args: `);
        host.edit(argument.end, outer.end, ' }');
      }
    }
  };
  if (held) {
    // The holder is named again where the call is, and the arguments are what the key says: a name, and literals or constants.
    const holder = root ? undefined : host.skipOuter(receiver);
    const why = !constant ? `the arguments of "${name}" there are not literals or constants`
      : holder && holder.kind !== k.Identifier ? `"${host.text(receiver)}", the object "${name}" is read on there, is no name the call can use again`
      : undefined;
    if (why) {
      host.report(code, into,
        `"${host.text(into)}" holds ${held.read} (${held.declaration}), but ${why}, so ${where} cannot ${verb} it. ` +
        `Write the read at the option itself (${named.split('.')[1]}: ${held.read}).`, recipe('derived'));
      return { element };
    }
  } else host.notRead(target);
  if (!root) host.readsKeys(receiver);
  if (constant) {
    const sortKey = (arg: Argument) => `(${arg.name}: ${printValue(arg.value)})`;
    args.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
    if (!held) host.notRead(access);
    emit(host.responseKey(name, args));
    return { element, check };
  }
  const called = literal && host.firstCall(literal);
  if (called) {
    // Calls are not moved to where the query starts, so the list's query cannot have this value.
    host.notRead(access);
    host.report(codes.insertArguments, called,
      `The arguments of "${name}" in ${named} call ${host.text((called as Ast.CallExpression).expression ?? called)}(), so they ` +
      `cannot be the values a query on screen read the list with: write them as in the read that shows the list ` +
      `(${name}({ limit }) where the list is ${name}({ limit })), or as literals or constants.`, 'call');
    return { element };
  }
  // Arguments known when the code runs (`{ limit }`, a prop): read like the query reads
  // them, with the same variables, so the response key is the one its list has.
  host.keyOfRead(access, (key, paths, argumentPaths) => {
    if (key !== undefined) emit(key, paths, argumentPaths);
    else {
      host.report(codes.insertArguments, call!.arguments[0] ?? into,
        `The arguments of "${name}" in ${named} could not be read like a query reads them: write them as in the read that ` +
        `shows the list (${name}({ limit }) where the list is ${name}({ limit })), or as literals or constants.`, 'call');
    }
  });
  return { element, check };
}

/**
 * The object literals a list in an inserted value is written as: the items of an array
 * literal (spreading such lists too), or what the callback of `xs.map(...)` (`flatMap`,
 * after `filter(...)` or anything else) returns. Undefined when it is written some other
 * way, which the compiler cannot see the items of.
 */
export function listItems(host: OptimisticHost, value: Ast.Node): Ast.Node[] | undefined {
  const k = host.kind;
  const node = host.skipOuter(value);
  if (node.kind === k.ArrayLiteralExpression) {
    const items: Ast.Node[] = [];
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      if (element.kind !== k.SpreadElement) {
        items.push(element);
        continue;
      }
      const spread = listItems(host, (element as Ast.SpreadElement).expression);
      if (!spread) return undefined;
      items.push(...spread);
    }
    return items;
  }
  if (node.kind !== k.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  const callee = host.skipOuter(call.expression);
  const method = callee.kind === k.PropertyAccessExpression ? host.nameOfProperty((callee as Ast.PropertyAccessExpression).name) : undefined;
  if (method !== 'map' && method !== 'flatMap') return undefined;
  const fn = call.arguments[0] && host.skipOuter(call.arguments[0]);
  if (!fn || (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression)) return undefined;
  const returned = returnedExpressions(host, fn as Ast.ArrowFunction);
  if (!returned?.length) return undefined;
  if (method === 'map') return returned;
  // `flatMap`: each callback returns a list of items (or one item).
  const items: Ast.Node[] = [];
  for (const each of returned) {
    const inner = host.skipOuter(each).kind === k.ArrayLiteralExpression ? listItems(host, each) : [each];
    if (!inner) return undefined;
    items.push(...inner);
  }
  return items;
}

/**
 * The values an optimistic value, an inserted value or a part of one may have when it is
 * written as a condition: the arms of `c ? a : b`, the right of `c && a` (or nothing), both
 * sides of `a ?? b`, each checked alone. `empty` when one of them is nothing (`null`,
 * `undefined`, `false`, or the falsy left of `&&`): no object there.
 */
export function alternatives(host: OptimisticHost, value: Ast.Node): { nodes: Ast.Node[]; empty: boolean } {
  const k = host.kind;
  const node = host.skipOuter(value);
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    const yes = alternatives(host, conditional.whenTrue);
    const no = alternatives(host, conditional.whenFalse);
    return { nodes: [...yes.nodes, ...no.nodes], empty: yes.empty || no.empty };
  }
  if (node.kind === k.BinaryExpression) {
    const binary = node as Ast.BinaryExpression;
    const operator = binary.operatorToken.kind;
    if (operator === k.AmpersandAmpersandToken) return { ...alternatives(host, binary.right), empty: true };
    if (operator === k.QuestionQuestionToken) {
      const left = alternatives(host, binary.left);
      const right = alternatives(host, binary.right);
      return { nodes: [...left.nodes, ...right.nodes], empty: left.empty || right.empty };
    }
  }
  if (node.kind === k.NullKeyword || node.kind === k.FalseKeyword || (node.kind === k.Identifier && host.text(node) === 'undefined')) {
    return { nodes: [], empty: true };
  }
  return { nodes: [value], empty: false };
}

/** One shape for the arms of a conditional value: the key fields and the nested objects of each. */
function mergeShapes(shapes: readonly OptimisticShape[]): OptimisticShape {
  const [first, ...rest] = shapes;
  if (!first) return { keys: {} };
  let out = first;
  for (const shape of rest) {
    const fields: Record<string, OptimisticShape> = { ...out.fields };
    for (const [name, nested] of Object.entries(shape.fields ?? {})) fields[name] = fields[name] ? mergeShapes([fields[name]!, nested]) : nested;
    const typed: Record<string, OptimisticShape> = { ...out.typed };
    for (const [name, nested] of Object.entries(shape.typed ?? {})) typed[name] = typed[name] ? mergeShapes([typed[name]!, nested]) : nested;
    out = {
      ...out,
      ...shape,
      keys: { ...out.keys, ...shape.keys },
      ...(Object.keys(fields).length ? { fields } : {}),
      ...(out.typed || shape.typed ? { typed } : {}),
    };
  }
  return out;
}

/** What a function literal returns: its expression body, or each `return` of its own body (none without a value). */
function returnedExpressions(host: OptimisticHost, fn: Ast.ArrowFunction | Ast.FunctionExpression): Ast.Node[] | undefined {
  const k = host.kind;
  const body = fn.body as Ast.Node | undefined;
  if (!body) return undefined;
  if (body.kind !== k.Block) return [body];
  const out: Ast.Node[] = [];
  let ok = true;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.ArrowFunction || node.kind === k.FunctionExpression || node.kind === k.FunctionDeclaration ||
      node.kind === k.MethodDeclaration || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return;
    if (node.kind === k.ReturnStatement) {
      const expression = (node as Ast.ReturnStatement).expression;
      if (expression) out.push(expression);
      else ok = false;
      return;
    }
    node.forEachChild(visit);
  };
  body.forEachChild(visit);
  return ok ? out : undefined;
}

/**
 * The object `insert` shows: written in the call, with the key fields of its type (a new
 * one gets `temporaryId()`), and fields of that type without arguments. Nested objects may
 * be literals too, or query data (`author: viewer`); a list of objects is `[]`, a list of
 * literals or `xs.map((x) => ({ ... }))`, each item checked like the value. Returns what it
 * writes, for the check against what the list's items read, or undefined where it is reported.
 * Written as a condition (`c ? { ... } : { ... }`, `c ? { ... } : null`, `c && { ... }`),
 * each arm is one such object, checked alone; an arm that is nothing inserts nothing, which
 * an item of a list cannot be (`item`).
 */
function insertValue(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  where: string,
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  nested?: string,
  item?: boolean,
): WrittenObject[] | undefined {
  const arms = alternatives(host, value);
  if (arms.empty && item) {
    host.report(codes.insertValue, value,
      `An item of a list in the value ${where} inserts cannot be nothing ("${host.text(value)}" may be null, undefined or false): ` +
      'the list would hold it. Write the items it has, like xs.filter((x) => x.ready).map((x) => ({ ... })).', 'item');
    return undefined;
  }
  const out: WrittenObject[] = [];
  let ok = true;
  for (const arm of arms.nodes) {
    const written = insertObject(host, arm, type, where, entities, nested);
    if (written) out.push(written);
    else ok = false;
  }
  return ok ? out : undefined;
}

function insertObject(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  where: string,
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }>,
  nested?: string,
): WrittenObject | undefined {
  const k = host.kind;
  const node = host.skipOuter(value);
  const what = nested ? `the ${nested} in the value ${where} inserts` : `the value ${where} inserts`;
  const What = what[0]!.toUpperCase() + what.slice(1);
  if (node.kind !== k.ObjectLiteralExpression) {
    // Query data of the row's type (an existing label, read from the repository's labels): what its own query selects
    // of it has to cover what the list's items read, checked once the project is linked.
    const types = nested ? [] : host.carried(host.typeAt(node)).filter((each) => isObjectType(host.schema.schema.getType(each)));
    const data = types.length === 1 && host.schema.possibleTypes(type).includes(types[0]!) ? types[0] : undefined;
    if (data === undefined) {
      host.report(codes.insertValue, value,
        `Write ${what} as an object literal, like { id: temporaryId(), text }, ${nested ? '' : `or pass query data of a ${type} (an object read from a query), `}` +
        `not "${host.text(value)}": the compiler checks it has the fields the list's items read.`, 'literal');
      return undefined;
    }
    const keys = host.keyFieldsOf(data);
    if (!keys.length) {
      host.report(codes.insertValue, node,
        `${What} is a ${data}, and ${noKey(host, data)}: nothing tells it from the ${data} the server returns, so the list cannot ` +
        'show it while the mutation runs. Leave insert out: the list refreshes when the mutation returns.', 'keyless');
      return undefined;
    }
    entities[data] ??= { keys, fields: [] };
    host.readsKeys(node);
    return { type: data, start: host.start(node), end: node.end, fields: new Map(), whole: { text: host.text(node), sources: host.dataSources(node) } };
  }
  const written = new Map<string, { property: Ast.Node; value: Ast.Node }>();
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    const name = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
      ? host.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
    if (name === undefined) {
      host.report(codes.insertValue, property,
        `Write each field of ${what} as "name: value"${property.kind === k.SpreadAssignment ? ' instead of spreading' : ''}: the ` +
        'compiler checks each field against the type of the list\'s items.', 'spread');
      return undefined;
    }
    written.set(name, { property, value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name });
  }
  let concrete = type;
  const typename = written.get('__typename');
  const given = typename && host.skipOuter(typename.value);
  if (given && (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral)) concrete = (given as Ast.StringLiteral).text;
  if (!host.schema.possibleTypes(type).includes(concrete) || host.schema.isAbstract(concrete)) {
    host.report(codes.insertValue, typename?.value ?? node,
      `${What} is a ${type}, which can be ${host.schema.possibleTypes(type).join(' or ')}: write which one it is, ` +
      `{ __typename: '${host.schema.possibleTypes(type)[0] ?? type}', ... }.`, 'type');
    return undefined;
  }
  // A nested object's type is the field's, which only the compiler knows: the runtime builds
  // the item from what is written, so it is written in (the list's item type the runtime has).
  if (nested && !typename) host.edit(host.start(node) + 1, host.start(node) + 1, ` __typename: ${JSON.stringify(concrete)},`);
  const keys = host.keyFieldsOf(concrete);
  if (!nested && !keys.length) {
    // The runtime tells the object it shows from the one the server returns (and from the list's own) by its key.
    host.report(codes.insertValue, node,
      `${What} is a ${concrete}, and ${noKey(host, concrete)}: nothing tells it from the ` +
      `${concrete} the server returns, so the list cannot show it while the mutation runs. Leave insert out: the list refreshes ` +
      'when the mutation returns.', 'keyless');
    return undefined;
  }
  if (keys.length) entities[concrete] ??= { keys, fields: [] };
  const missing = keys.filter((key) => !written.has(key));
  let ok = true;
  if (missing.length) {
    ok = false;
    host.report(codes.insertValue, node,
      `${What} has no ${missing.join(', ')}: write ${missing.map((key) => `${key}: temporaryId()`).join(', ')} for an object the ` +
      'server has not made yet (temporaryId() from the runtime makes one that cannot collide).', 'key');
  }
  const fields = new Map<string, readonly WrittenObject[]>();
  const data = new Map<string, { text: string; sources: () => readonly DataSource[] }[]>();
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definition = host.schema.field(concrete, name);
    if (!definition) {
      ok = false;
      host.report(codes.insertValue, entry.property, `${concrete} has no field "${name}", so ${what} cannot have one.`, 'field');
      continue;
    }
    // A field with arguments (`avatar(size)`, `comments(first)`) is written once: a new object's
    // value for every set of arguments, which the runtime gives each read of it in the list.
    const named = getNamedType(definition.type);
    if (!isCompositeType(named)) {
      fields.set(name, []);
      continue;
    }
    // Each arm of a condition alone (`c ? { ... } : null`, `c ? xs.map(...) : []`); null is none.
    const list = isListType(getNullableType(definition.type));
    const out: WrittenObject[] = [];
    for (const arm of alternatives(host, entry.value).nodes) {
      const given = host.skipOuter(arm);
      if (list) {
        const items = listItems(host, arm);
        if (!items) {
          ok = false;
          host.report(codes.insertValue, arm,
            `Write "${name}" of ${what} as a list the compiler can see the items of: [] for none yet, a list of object literals ` +
            `([{ ${host.keyFieldsOf(named.name).length && !host.schema.isAbstract(named.name) ? `${host.keyFieldsOf(named.name)[0]}: temporaryId(), ` : ''}... }]) ` +
            `or ${host.text(arm).length < 40 ? host.text(arm) : 'items'}.map((item) => ({ ... })), not "${host.text(arm)}": ` +
            `each ${named.name} is checked like the value, against what the list's items read of it.`, 'list');
          continue;
        }
        for (const item of items) {
          const each = insertValue(host, item, named.name, where, entities, `${named.name} in ${name}`, true);
          if (each) out.push(...each);
          else ok = false;
        }
        continue;
      }
      if (given.kind === k.ObjectLiteralExpression) {
        const each = insertObject(host, arm, named.name, where, entities, name);
        if (each) out.push(each);
        else ok = false;
        continue;
      }
      // Query data, like the viewer: it has to have what the list's items read of it.
      host.readsKeys(given);
      data.set(name, [...data.get(name) ?? [], { text: host.text(arm), sources: host.dataSources(given) }]);
    }
    fields.set(name, out);
  }
  return ok ? { type: concrete, start: host.start(node), end: node.end, fields, ...(data.size ? { data } : {}) } : undefined;
}
