/**
 * What the artifact of a development build carries for the runtime's checks (the
 * `verify` option of the transform): how the operation binds each fragment's
 * arguments, so a read inside a fragment component can be compared with the value the
 * operation was started with, the defaults of its variables, and which response keys
 * are selected only under a condition, so the guard can say why such a field is missing.
 *
 * A fragment spread with different values in one operation is printed once per set of
 * values. Each one is spread at its own place in the response, so the runtime tells
 * them apart by the response path of the data a read is made on (`spreads`).
 */
import {
  getNamedType,
  isCompositeType,
  isScalarType,
  isSpecifiedScalarType,
  Kind,
  parse,
  parseValue,
  TypeInfo,
  valueFromASTUntyped,
  visit as visitDocument,
  visitWithTypeInfo,
  type DirectiveNode,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { ArgValue } from '../ir.ts';

type Bound = { variable: string } | { value: unknown };

export interface VerifyInfo {
  /** Per fragment, the arguments every spread of it binds to the same value or variable. */
  fragments?: Record<string, Record<string, Bound>>;
  /**
   * Per fragment spread with different values: each spread's response path (response
   * keys, without list indexes) and what it binds its arguments to there; for a site with
   * response keys of its own (see `KeyPlan` in link.ts), its key for each shared one and where the site is.
   */
  spreads?: Record<string, { path: string[]; args: Record<string, Bound>; keys?: Record<string, string>; site?: string }[]>;
  defaults?: Record<string, unknown>;
  conditions?: Record<string, string[]>;
  /** Variables computed from a context where the query starts, with the contexts they read. */
  contexts?: Record<string, string[]>;
  /**
   * Response keys of fields that return a custom scalar (`JSON`): what is inside is the server's own, no fields of the
   * operation. False when the key is a field of objects at another place in it.
   */
  scalars?: Record<string, boolean>;
}

/** Scalar types of TypeScript no object is given as. */
const PRIMITIVE = /^(?:string|number|boolean|bigint)$/;

/** The schema and the config's types of its custom scalars. */
export interface ScalarTypes {
  readonly schema: GraphQLSchema;
  readonly scalars: Readonly<Record<string, string>>;
}

/** What the guard needs in a build without the check of arguments (`guard`): the custom scalars alone. */
export function guardInfo(document: string, types: ScalarTypes): VerifyInfo | undefined {
  const scalars = scalarKeys(parse(document, { noLocation: true }), types);
  return scalars && { scalars };
}

/** The response keys that hold a custom scalar (`scalars`), but for those the config types as a string or number. */
function scalarKeys(ast: DocumentNode, { schema, scalars: types }: ScalarTypes): Record<string, boolean> | undefined {
  const info = new TypeInfo(schema);
  const scalars = new Set<string>();
  const objects = new Set<string>();
  visitDocument(ast, visitWithTypeInfo(info, {
    Field(node) {
      const type = getNamedType(info.getType());
      const key = node.alias?.value ?? node.name.value;
      if (isCompositeType(type)) objects.add(key);
      else if (isScalarType(type) && !isSpecifiedScalarType(type) && !(Object.hasOwn(types, type.name) && PRIMITIVE.test(types[type.name]!))) scalars.add(key);
    },
  }));
  return scalars.size ? Object.fromEntries([...scalars].sort().map((key) => [key, !objects.has(key)])) : undefined;
}

/** A fragment argument's value as the runtime compares it; undefined when it holds variables inside. */
function bound(value: ArgValue | undefined): { variable: string } | { value: unknown } | undefined {
  if (!value) return { value: undefined };
  if (value.kind === 'variable') return { variable: value.name };
  const plain = (inner: ArgValue): { value: unknown } | undefined => {
    if (inner.kind === 'variable') return undefined;
    if (inner.kind === 'constant') return { value: valueFromASTUntyped(parseValue(inner.text)) };
    if (inner.kind === 'list') {
      const items = inner.items.map(plain);
      return items.every((item) => item) ? { value: items.map((item) => item!.value) } : undefined;
    }
    const fields = inner.fields.map((field) => [field.name, plain(field.value)] as const);
    return fields.every(([, item]) => item) ? { value: Object.fromEntries(fields.map(([name, item]) => [name, item!.value])) } : undefined;
  };
  return plain(value);
}

/** Variables of the `@include`/`@skip` directives in a list. */
function conditionVariables(directives: readonly DirectiveNode[] | undefined): string[] {
  const out: string[] = [];
  for (const directive of directives ?? []) {
    if (directive.name.value !== 'include' && directive.name.value !== 'skip') continue;
    for (const arg of directive.arguments ?? []) if (arg.value.kind === Kind.VARIABLE) out.push(arg.value.name.value);
  }
  return out;
}

/** The arguments of an environment the runtime can compare. */
function boundArgs(env: ReadonlyMap<string, ArgValue | undefined>): Record<string, Bound> {
  const args: Record<string, Bound> = {};
  for (const [name, value] of env) {
    const known = bound(value);
    if (known) args[name] = known;
  }
  return args;
}

export function verifyInfo(
  document: string,
  types: ScalarTypes,
  bindings: ReadonlyMap<string, ReadonlyMap<string, ArgValue | undefined>>,
  specialized: ReadonlyMap<string, { fragment: string; env: ReadonlyMap<string, ArgValue | undefined>; keys?: Readonly<Record<string, string>>; site?: string }> = new Map(),
  contexts: Readonly<Record<string, readonly string[]>> = {},
): VerifyInfo | undefined {
  const info: VerifyInfo = {};
  // A read that differs from such a variable is most likely under another provider: the check says which context.
  if (Object.keys(contexts).length) info.contexts = Object.fromEntries(Object.entries(contexts).map(([name, list]) => [name, [...list]]));
  const ast = parse(document, { noLocation: true });
  const definitions = new Map<string, FragmentDefinitionNode>();
  for (const definition of ast.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) definitions.set(definition.name.value, definition);

  // A fragment with a site of keys of its own is told apart by place, even when every spread binds alike.
  const keyedFragments = new Set([...specialized.values()].filter((each) => each.keys).map((each) => each.fragment));
  const fragments: NonNullable<VerifyInfo['fragments']> = {};
  for (const [fragment, env] of bindings) {
    if (keyedFragments.has(fragment)) continue;
    const args = boundArgs(env);
    if (Object.keys(args).length) fragments[fragment] = args;
  }

  // Fragments spread with different values: where each specialization is spread.
  const spreads: NonNullable<VerifyInfo['spreads']> = {};
  const place = (set: SelectionSetNode | undefined, path: readonly string[], seen: ReadonlySet<string>): void => {
    for (const selection of set?.selections ?? []) {
      if (selection.kind === Kind.FIELD) {
        place(selection.selectionSet, [...path, selection.alias?.value ?? selection.name.value], seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        place(selection.selectionSet, path, seen);
      } else {
        const name = selection.name.value;
        const specialization = specialized.get(name) ?? (keyedFragments.has(name) && bindings.has(name) ? { fragment: name, env: bindings.get(name)! } : undefined);
        if (specialization && (!bindings.has(specialization.fragment) || keyedFragments.has(specialization.fragment))) {
          const list = (spreads[specialization.fragment] ??= []);
          const args = boundArgs(specialization.env);
          // A site with keys of its own: the keys its fields are under there, and where it is.
          const own = specialization.keys ? { keys: { ...specialization.keys }, site: specialization.site! } : {};
          const key = JSON.stringify([path, args, own]);
          if (!list.some((entry) => JSON.stringify([entry.path, entry.args, entry.keys ? { keys: entry.keys, site: entry.site } : {}]) === key)) list.push({ path: [...path], args, ...own });
        }
        if (!seen.has(name)) place(definitions.get(name)?.selectionSet, path, new Set([...seen, name]));
      }
    }
  };
  for (const definition of ast.definitions) if (definition.kind === Kind.OPERATION_DEFINITION) place(definition.selectionSet, [], new Set());
  for (const [fragment, list] of Object.entries(spreads)) {
    list.sort((a, b) => (JSON.stringify(a.path) < JSON.stringify(b.path) ? -1 : 1));
    if (keyedFragments.has(fragment)) continue;
    // An argument every spread binds alike is checked wherever the data comes from.
    const agreed: Record<string, Bound> = {};
    for (const [name, value] of Object.entries(list[0]!.args)) {
      if (list.every((entry) => name in entry.args && JSON.stringify(entry.args[name]) === JSON.stringify(value))) agreed[name] = value;
    }
    if (Object.keys(agreed).length) fragments[fragment] = agreed;
  }
  if (Object.keys(fragments).length) info.fragments = fragments;
  if (Object.keys(spreads).length) info.spreads = spreads;

  // A field is selected under a condition when it, or an inline fragment or fragment
  // spread between it and its parent field, has one.
  // A variable left out takes the default of its definition (`$n: Int = 2`, from a fragment argument's default).
  const defaults: Record<string, unknown> = {};
  for (const definition of ast.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    for (const variable of definition.variableDefinitions ?? []) {
      if (variable.defaultValue) defaults[variable.variable.name.value] = valueFromASTUntyped(variable.defaultValue);
    }
  }
  if (Object.keys(defaults).length) info.defaults = defaults;
  const conditions = new Map<string, Set<string>>();
  const visit = (set: SelectionSetNode | undefined, around: readonly string[], seen: ReadonlySet<string>): void => {
    for (const selection of set?.selections ?? []) {
      const own = [...around, ...conditionVariables(selection.directives)];
      if (selection.kind === Kind.FIELD) {
        if (own.length) {
          const key = selection.alias?.value ?? selection.name.value;
          let known = conditions.get(key);
          if (!known) conditions.set(key, (known = new Set()));
          for (const name of own) known.add(name);
        }
        visit(selection.selectionSet, [], seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        visit(selection.selectionSet, own, seen);
      } else {
        const name = selection.name.value;
        if (seen.has(name)) continue;
        visit(definitions.get(name)?.selectionSet, own, new Set([...seen, name]));
      }
    }
  };
  for (const definition of ast.definitions) if (definition.kind === Kind.OPERATION_DEFINITION) visit(definition.selectionSet, [], new Set());
  if (conditions.size) info.conditions = Object.fromEntries([...conditions].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, names]) => [key, [...names].sort()]));

  const scalars = scalarKeys(ast, types);
  if (scalars) info.scalars = scalars;

  return Object.keys(info).length ? info : undefined;
}
