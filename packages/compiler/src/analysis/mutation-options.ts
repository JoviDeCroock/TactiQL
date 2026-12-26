/**
 * The options object of a mutation call (`{ optimistic, patch, remove, insert, refetch }`):
 * which options it carries and the value written for each, read from syntax. The checker is
 * asked only whether a spread, a variable or a computed name there may carry an option the
 * compiler cannot read.
 */
import type { Ast, Sync } from '../checker/backend.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import type { OptimisticHost } from './optimistic.ts';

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
 * The `optimistic`, `remove`, `insert` and `patch` properties of a mutation call's options. The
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
export function members(host: OptimisticHost, type: Sync.Type): Sync.Type[] {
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
