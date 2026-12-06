/**
 * `mutation.field(args, { optimistic: { ... } })`: the values to show while the
 * mutation runs. The literal is read like a selection: every key written in it is
 * selected on the mutation's result (the server's value replaces it there), and the
 * runtime gets, per object in the literal, how to find that object in query data
 * (its typename and key fields), so it never looks at the schema.
 *
 * Only syntax and the schema are involved: no checker requests.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, type GraphQLField } from 'graphql';
import type { Ast } from './backend.ts';
import { codes } from './diagnostics.ts';
import { createSelectionSet, type OptimisticShape, type SelectionSet } from './ir.ts';
import type { SchemaModel } from './schema.ts';

/** What the analysis of a module lends the optimistic literal's analysis. */
export interface OptimisticHost {
  readonly kind: typeof Ast.SyntaxKind;
  readonly schema: SchemaModel;
  /** The fields that identify an object of a type. */
  keyFieldsOf(type: string): readonly string[];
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
 * The `optimistic` property of a mutation call's options, when the options are an
 * object literal; reports an `optimistic` the compiler cannot read.
 */
export function optimisticValue(host: OptimisticHost, options: Ast.Node | undefined): Ast.Node | undefined {
  const k = host.kind;
  if (!options) return undefined;
  const node = host.skipOuter(options);
  if (node.kind !== k.ObjectLiteralExpression) return undefined;
  for (const property of (node as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.ShorthandPropertyAssignment && host.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === 'optimistic') {
      host.report(codes.optimisticLiteral, property,
        'Write the optimistic value as an object literal in the call, { optimistic: { id: todo.id, done: !todo.done } }, ' +
        'not as a variable: the compiler selects every field written in it, so it has to see them.');
      return undefined;
    }
    if (property.kind === k.PropertyAssignment && host.nameOfProperty((property as Ast.PropertyAssignment).name) === 'optimistic') {
      return (property as Ast.PropertyAssignment).initializer;
    }
  }
  return undefined;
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
        'as the optimistic value of a mutation that returns it.');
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
