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
  isObjectType,
  type GraphQLField,
  type GraphQLInputType,
} from 'graphql';
import type { Ast, Sync } from '../checker/backend.ts';
import { codes, type Code, type RecipeId } from '../diagnostics/diagnostics.ts';
import {
  createSelectionSet,
  type ArgValue,
  type Argument,
  type DataSource,
  type FeedOrigin,
  type InsertCheck,
  type OptimisticShape,
  type SelectionSet,
  type ValueCheck,
} from '../ir.ts';
import type { SchemaModel } from '../schema/schema.ts';
import type { Lazy } from '../checker/text-reads.ts';
import { members } from './mutation-options.ts';
import { fieldsDiffer, mergeShapes, type Merging, ofTypes } from './optimistic-shapes.ts';
import { valueField } from './optimistic-values.ts';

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
  batch<T>(requests: readonly Generator<unknown, T, never>[]): T[];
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
      problems.push(`keys: { ${type}: ... }: there is no type ${type} in the schema${schema.nearestType(type)}.`);
      continue;
    }
    if (!isObjectType(named)) {
      const members = schema.isAbstract(type) ? ` Name each type it can be (${schema.possibleTypes(type).slice(0, 3).join(', ')}${schema.possibleTypes(type).length > 3 ? ', ...' : ''}).` : '';
      problems.push(`keys: { ${type}: ... }: ${type} is not an object type; keys are an object type's.${members}`);
      continue;
    }
    for (const name of fields ?? []) {
      const field = schema.field(type, name);
      if (!field) problems.push(`keys: { ${type}: [...] }: ${type} has no field "${name}"${schema.nearestField([type], name, true)}.`);
      else if (field.args.length) problems.push(`keys: { ${type}: [...] }: ${type}.${name} takes arguments; a key field takes none.`);
      else if (isCompositeType(getNamedType(field.type))) {
        problems.push(`keys: { ${type}: [...] }: ${type}.${name} is ${String(field.type)}, an object; a key field holds a value (a scalar or an enum) of ${type} itself.`);
      }
    }
  }
  return problems;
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
  writes?: Record<string, string[]>,
): OptimisticShape | undefined {
  if (isListType(getNullableType(field.type))) {
    host.report(codes.optimisticList, value,
      `${field.name}() returns a list (${String(field.type)}); an optimistic value changes objects that are on screen, found by ` +
      'their key fields, and cannot add to or remove from a list. Leave it out: lists refresh when the mutation returns ' +
      '(insert: and remove: next to optimistic change lists while it runs).', 'result');
    return undefined;
  }
  const type = host.schema.compositeFieldType(field);
  if (!type || !set) return typedShape(host, field, value, writes);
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
 * succeeds. The shape has one entry per type in `typed`; the fields it writes go in `writes`, as a patch's do.
 */
function typedShape(host: OptimisticHost, field: GraphQLField<unknown, unknown>, value: Ast.Node, writes?: Record<string, string[]>): OptimisticShape | undefined {
  return typedPatch(host, field, value, 'optimistic', writes);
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
    // The same type twice (or an object named twice): one shape with what each of them writes.
    const before = typed[type.name];
    typed[type.name] = before ? mergeShapes([before, shape], mergingAt(host, item, where)) : shape;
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
      host.report(codes.optimisticTarget, property, `${type} has no field "${named}"${host.schema.nearestField([type], named)}, so a patch cannot show one.`, 'field');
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

export function objectShape(host: OptimisticHost, value: Ast.Node, type: string, set: SelectionSet, where: string, creates = false, nested = false): OptimisticShape | undefined {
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
    return ok ? mergeShapes(shapes, mergingAt(host, value, where)) : undefined;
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

  // One object of several types (`__typename: item.__typename`) whose fields are of other types on each (`owner` is a User
  // on one, a Team on the other): each type's shape apart, which the runtime takes by the typename the object has.
  const whole = types.length > 1 && types.length === possible.length;
  const shared = (name: string) => whole && !!host.schema.field(type, name);
  if ([...written.keys()].some((name) => !shared(name) && fieldsDiffer(host.schema, types, name))) {
    const shapes = types.map((one, index) => typesShape(host, node, type, [one],
      // (A field none of them has is said once.)
      new Map([...written].filter(([name]) => host.schema.field(one, name) || (!index && !types.some((other) => host.schema.field(other, name))))), set, where, ok, creates));
    return shapes.every((shape) => !!shape) ? mergeShapes(shapes, mergingAt(host, value, where)) : undefined;
  }
  return typesShape(host, node, type, types, written, set, where, ok, creates);
}

/** The shape of an object literal that is of one of `types`, with the fields `written` in it: `ok` where nothing was reported of it yet. */
function typesShape(
  host: OptimisticHost,
  node: Ast.Node,
  type: string,
  types: readonly string[],
  written: ReadonlyMap<string, { property: Ast.Node; value: Ast.Node }>,
  set: SelectionSet,
  where: string,
  ok: boolean,
  creates: boolean,
): OptimisticShape | undefined {
  const k = host.kind;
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
  const whole = types.length > 1 && types.length === host.schema.possibleTypes(type).length;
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
      host.report(codes.optimisticTarget, entry.property, `${type} has no field "${name}"${host.schema.nearestField(whole ? [type] : types, name)}, so ${inPatch(where) ? 'a patch' : 'an optimistic value'} cannot show one.`, 'field');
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
      host.report(codes.optimisticTarget, entry.property, `${types.join(' | ')} has no field "${name}"${host.schema.nearestField(types, name)}, so ${inPatch(where) ? 'a patch' : 'an optimistic value'} cannot show one.`, 'field');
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
  return ok ? ofTypes(shape, types) : undefined;
}

/** How the shapes of `value`'s arms are merged: a field that is one thing in a value and another in the next is reported, one shape cannot say both. */
export function mergingAt(host: OptimisticHost, value: Ast.Node, where: string): Merging {
  return {
    schema: host.schema,
    clash: (field) => host.report(codes.optimisticList, value,
      `"${field}" in ${where} is an object with key fields on one of the types written here and a value of its object on another, ` +
      `so nothing tells which of them to look for on screen. Leave "${field}" out of one of them: it shows the new value when the mutation returns.`, 'field'),
  };
}

/** The host of an optimistic value on a mutation's result, which may write values (not a `patch`). */
function valuesHost(host: OptimisticHost, where: string): ListOptionsHost | undefined {
  return !inPatch(where) && 'valueCheck' in host ? (host as ListOptionsHost) : undefined;
}

/** Whether no type a value of `name` can be has key fields. */
export function keylessType(host: OptimisticHost, name: string): boolean {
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

export function inlineSet(set: SelectionSet, type: string): SelectionSet {
  let inline = set.inline.get(type);
  if (!inline) set.inline.set(type, (inline = createSelectionSet(type)));
  return inline;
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
  feedOrigin(node: Ast.Node): Lazy<FeedOrigin>;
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
  dataSources(node: Ast.Node): Lazy<readonly DataSource[]>;
  /** An insert to check against what its list's items read, once the project is linked. */
  insertCheck(check: InsertCheck): void;
  /** `remove: { from: list, value }` of a list read from query data: the list, and the types it takes out of it (`removes`). */
  removeCheck(check: InsertCheck): void;
  /** A field an optimistic value writes whole, to check against what the queries read there once the project is linked. */
  valueCheck?(check: ValueCheck): void;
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

/** What a function literal returns: its expression body, or each `return` of its own body (none without a value). */
export function returnedExpressions(host: OptimisticHost, fn: Ast.ArrowFunction | Ast.FunctionExpression): Ast.Node[] | undefined {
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
