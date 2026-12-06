/**
 * `mutation.field(args, { optimistic: { ... } })`: the values to show while the
 * mutation runs. The literal is read like a selection: every key written in it is
 * selected on the mutation's result (the server's value replaces it there), and the
 * runtime gets, per object in the literal, how to find that object in query data
 * (its typename and key fields), so it never looks at the schema.
 *
 * The literal is read from syntax and the schema. The checker is asked only about the
 * options around it: whether a spread, a variable or a computed name there may carry
 * an `optimistic` the compiler cannot read (one round trip for their types, one for
 * their properties).
 */
import {
  getNamedType,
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
  type GraphQLObjectType,
  type SelectionSetNode,
} from 'graphql';
import type { Ast, Sync } from './backend.ts';
import { codes } from './diagnostics.ts';
import { createSelectionSet, type NullableShape, type OptimisticShape, type SelectionSet } from './ir.ts';
import type { SchemaModel } from './schema.ts';

/** What the analysis of a module lends the optimistic literal's analysis. */
export interface OptimisticHost {
  readonly kind: typeof Ast.SyntaxKind;
  readonly schema: SchemaModel;
  /** The fields that identify an object of a type. */
  keyFieldsOf(type: string): readonly string[];
  readonly sync: typeof Sync;
  readonly checker: Sync.Checker;
  /** Runs checker requests (their `.gen` forms) in one round trip. */
  batch<T>(requests: readonly Generator<unknown, T, any>[]): T[];
  /** The types of nodes, asked in one round trip. */
  typesOf(nodes: readonly Ast.Node[]): Sync.Type[];
  skipOuter(node: Ast.Node): Ast.Node;
  nameOfProperty(name: Ast.Node | undefined): string | undefined;
  text(node: Ast.Node): string;
  report(code: string, node: Ast.Node, message: string): void;
}

/**
 * The fields that find an object of `type` on screen for an optimistic value: the
 * configured key fields, or `id` when the config turns adding them to selections off.
 */
export function identityFields(schema: SchemaModel, keyFields: readonly string[], type: string): readonly string[] {
  return (keyFields.length ? keyFields : ['id']).filter((name) => schema.field(type, name)?.args.length === 0);
}

/**
 * The `optimistic` property of a mutation call's options. The options have to be an
 * object literal the compiler reads completely, as far as `optimistic` goes: a variable,
 * a spread or a computed name whose type may carry one is reported (it could hide the
 * value, or replace the one the compiler read and selected fields for). Ones whose
 * type cannot have it, like `{ context }`, are fine.
 */
export function optimisticValue(host: OptimisticHost, options: Ast.Node | undefined, where: string): Ast.Node | undefined {
  const k = host.kind;
  if (!options) return undefined;
  const node = host.skipOuter(options);
  if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') return undefined;
  if (node.kind !== k.ObjectLiteralExpression) {
    if (mayHave(host, [node], 'optimistic')[0]) {
      host.report(codes.optimisticLiteral, options,
        `Write the options of ${where} as an object literal in the call, like { optimistic: { id: todo.id, done: true } }, ` +
        `not "${host.text(options)}": its type allows an optimistic value, and the compiler has to see that value's fields ` +
        'to select them.');
    }
    return undefined;
  }
  let value: Ast.Node | undefined;
  let ok = true;
  const spreads: Ast.SpreadAssignment[] = [];
  const computed: Ast.ComputedPropertyName[] = [];
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.SpreadAssignment) {
      spreads.push(property as Ast.SpreadAssignment);
      continue;
    }
    const nameNode = (property as Ast.PropertyAssignment).name as Ast.Node | undefined;
    const name = host.nameOfProperty(nameNode);
    if (name === undefined) {
      if (nameNode?.kind === k.ComputedPropertyName) computed.push(nameNode as Ast.ComputedPropertyName);
      continue;
    }
    if (name !== 'optimistic') continue;
    if (property.kind === k.PropertyAssignment) {
      // The last one wins, as in JavaScript.
      value = (property as Ast.PropertyAssignment).initializer;
      continue;
    }
    ok = false;
    host.report(codes.optimisticLiteral, property,
      property.kind === k.ShorthandPropertyAssignment
        ? 'Write the optimistic value as an object literal in the call, { optimistic: { id: todo.id, done: !todo.done } }, ' +
            'not as a variable: the compiler selects every field written in it, so it has to see them.'
        : 'Write the optimistic value as a property with an object literal, { optimistic: { id: todo.id, done: !todo.done } }: ' +
            'the compiler selects every field written in it, so it has to see them.');
  }
  const carrying = mayHave(host, spreads.map((spread) => host.skipOuter(spread.expression)), 'optimistic');
  spreads.forEach((spread, index) => {
    if (!carrying[index]) return;
    ok = false;
    host.report(codes.optimisticLiteral, spread,
      `"${host.text(spread.expression)}" may hold an optimistic value, which would ${value ? 'replace the one written here' : 'be hidden'} ` +
      `when the options of ${where} are spread: the compiler selects the fields of the optimistic value it reads in the call. ` +
      'Spread only options without one (a type without an optimistic property, like { context }), and write the optimistic ' +
      'value in the call: { ...rest, optimistic: { id: todo.id, done: true } }.');
  });
  const named = mayName(host, computed.map((name) => host.skipOuter(name.expression)), 'optimistic');
  computed.forEach((name, index) => {
    if (!named[index]) return;
    ok = false;
    host.report(codes.optimisticLiteral, name,
      `Write the options of ${where} with plain names, { optimistic: { id: todo.id, done: true } }: "${host.text(name)}" may be ` +
      '"optimistic", and the compiler has to see the optimistic value to select its fields.');
  });
  return ok ? value : undefined;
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

/** Per node: whether its value may have a property `name` (declared, or by an index signature), by its type. */
function mayHave(host: OptimisticHost, nodes: readonly Ast.Node[], name: string): boolean[] {
  if (!nodes.length) return [];
  const { TypeFlags } = host.sync;
  const loose = looseFlags(host);
  const objects = TypeFlags.Object | TypeFlags.Intersection;
  const perNode = host.typesOf(nodes).map((type) => members(host, type));
  const asked = perNode.flatMap((list) => list.filter((member) => !(member.flags & loose) && member.flags & objects));
  const answers = host.batch<unknown>([
    ...asked.map((member) => host.checker.getPropertyOfType.gen(member, name)),
    ...asked.map((member) => host.checker.getIndexInfosOfType.gen(member)),
  ]);
  const known = new Map(asked.map((member, index) =>
    [member, !!answers[index] || (answers[asked.length + index] as readonly unknown[]).length > 0]));
  return perNode.map((list) => list.some((member) => !!(member.flags & loose) || !!known.get(member)));
}

/** Per node: whether its value may be the string `name`, by its type. */
function mayName(host: OptimisticHost, nodes: readonly Ast.Node[], name: string): boolean[] {
  if (!nodes.length) return [];
  const { TypeFlags } = host.sync;
  const loose = looseFlags(host);
  return host.typesOf(nodes).map((type) => members(host, type).some((member) =>
    member.flags & TypeFlags.StringLiteral ? (member as Sync.StringLiteralType).value === name
      : !!(member.flags & (loose | TypeFlags.String | TypeFlags.TemplateLiteral | TypeFlags.StringMapping))));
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
      'their key fields, and cannot add to or remove from a list. Leave it out: lists refresh when the mutation returns.');
    return undefined;
  }
  const type = host.schema.compositeFieldType(field);
  if (!type || !set) {
    host.report(codes.optimisticTarget, value,
      `${field.name}() returns ${String(field.type)}, not an object, so there is nothing an optimistic value could change. ` +
      'Leave it out, or return the changed object from the mutation.');
    return undefined;
  }
  return objectShape(host, value, type, set, `${field.name}()`);
}

function objectShape(host: OptimisticHost, value: Ast.Node, type: string, set: SelectionSet, where: string): OptimisticShape | undefined {
  const k = host.kind;
  const node = host.skipOuter(value);
  if (node.kind !== k.ObjectLiteralExpression) {
    host.report(codes.optimisticLiteral, value,
      `Write the optimistic value of ${where} as an object literal with the fields to show, like { id: todo.id, done: true }, ` +
      `not "${host.text(value)}": the compiler selects every field written in it, so it has to see them.`);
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
            `it has to see its name, and "${host.text(property)}" does not show one.`);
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
          `"${name}" is not a type ${where} can be; it can be ${possible.join(', ')}.`);
        return undefined;
      }
      types = [name];
    }
  } else if (host.schema.isAbstract(type)) {
    host.report(codes.optimisticTypename, node,
      `${where} is a ${type}, which can be ${possible.join(' or ')}: write which one this object is, ` +
      `{ __typename: '${possible[0] ?? type}', ... }, so the runtime knows which objects to change.`);
    return undefined;
  }

  const keys: Record<string, readonly string[]> = {};
  for (const name of types) {
    const fields = host.keyFieldsOf(name);
    if (!fields.length) {
      host.report(codes.optimisticKey, node,
        `${name} has no key fields (the keyFields config, \`id\` by default), so nothing tells which ${name} on screen this ` +
        `value is for. Leave ${where} out of the optimistic value; it refreshes when the mutation returns.`);
      return undefined;
    }
    const missing = fields.filter((key) => !written.has(key));
    // A spread may hold the key fields; it is reported already.
    if (missing.length && ok) {
      ok = false;
      host.report(codes.optimisticKey, node,
        `The ${name} in the optimistic value of ${where} has no ${missing.join(', ')}: objects on screen are found by their key ` +
        `fields, so without ${missing.length > 1 ? 'them' : 'it'} the value changes nothing; write ${missing.join(' and ')} in it. ` +
        'An object that is being created has no id yet: lists refresh when the mutation returns.');
    }
    keys[name] = fields;
  }

  const shape: OptimisticShape = { keys };
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definitions = types.flatMap((owner) => {
      const definition = host.schema.field(owner, name);
      return definition ? [{ owner, definition }] : [];
    });
    const definition = definitions[0]?.definition;
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${type} has no field "${name}", so an optimistic value cannot show one.`);
      continue;
    }
    if (definition.args.length) {
      ok = false;
      host.report(codes.optimisticArguments, entry.property,
        `"${name}" takes arguments, so its value depends on them and cannot be set optimistically. Leave it out: ` +
        'it shows the new value when the mutation returns.');
      continue;
    }
    const named = getNamedType(definition.type);
    const composite = isCompositeType(named);
    if (composite && isListType(getNullableType(definition.type))) {
      ok = false;
      host.report(codes.optimisticList, entry.property,
        `"${name}" is a list of ${named.name}: adding to it, removing from it or reordering it cannot be shown optimistically. ` +
        'Leave it out; lists refresh when the mutation returns. To change an object in it, write that object (with its id) ' +
        'as the optimistic value of a mutation that returns it. (A list of scalars can be written: it is replaced whole.)');
      continue;
    }
    for (const { owner } of definitions) {
      const target = owner === set.type ? set : inlineSet(set, owner);
      let selected = target.fields.get(name);
      if (!selected) {
        selected = { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null };
        target.fields.set(name, selected);
      }
      if (!composite || host.skipOuter(entry.value).kind === k.NullKeyword) continue;
      const nested = objectShape(host, entry.value, named.name, selected.set!, `${where}.${name}`);
      if (nested) (shape.fields ??= {})[name] = nested;
      else ok = false;
    }
  }
  return ok ? shape : undefined;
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
  const shapeOf = (type: GraphQLObjectType, nodes: readonly FieldNode[]): NullableShape | undefined => {
    const shape: Record<string, 0 | NullableShape> = {};
    for (const [key, fields] of collect(type, nodes.map((node) => node.selectionSet))) {
      const definition = type.getFields()[fields[0]!.name.value];
      const named = definition && getNamedType(definition.type);
      if (!named || !isCompositeType(named) || isListType(getNullableType(definition.type))) shape[key] = 0;
      else if (!isObjectType(named)) return undefined;
      else {
        const nested = shapeOf(named, fields);
        if (!nested) return undefined;
        shape[key] = nested;
      }
    }
    return shape;
  };

  const shapes: Record<string, NullableShape> = {};
  const walk = (type: GraphQLObjectType, sets: readonly (SelectionSetNode | undefined)[], path: string) => {
    const keyed = keyFieldsOf(type.name).length > 0;
    for (const [key, fields] of collect(type, sets)) {
      const definition = type.getFields()[fields[0]!.name.value];
      const named = definition && getNamedType(definition.type);
      if (!named || !isObjectType(named)) continue;
      const at = path ? `${path}.${key}` : key;
      if (keyed && !definition.args.length && !isNonNullType(definition.type) && !isListType(definition.type) && keyFieldsOf(named.name).length) {
        const shape = shapeOf(named, fields);
        if (shape) shapes[at] = shape;
      }
      walk(named, fields.map((field) => field.selectionSet), at);
    }
  };
  walk(root, [operation.selectionSet], '');
  return Object.keys(shapes).length ? shapes : undefined;
}
