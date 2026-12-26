/**
 * Whether an argument, input field or directive argument of the schema has a default. graphql 17 keeps a
 * default written in SDL, or read from introspection (which the compiler prints to SDL), in `default`, as
 * `{ literal }` or `{ value }`; one given in code (`defaultValue: 3`) stays in `defaultValue`. Every place
 * that asks whether a value must be given asks this, not one of the two.
 */
import { getNamedType, getNullableType, isInputObjectType, isNonNullType, valueFromASTUntyped, type ConstValueNode, type GraphQLArgument, type GraphQLInputType } from 'graphql';

/** The two places graphql keeps a default in. */
export interface Defaulted {
  readonly default?: unknown;
  readonly defaultValue?: unknown;
}

export const hasDefault = (input: Defaulted): boolean => input.default !== undefined || input.defaultValue !== undefined;

/** Whether a value must be given: non-null, without a default. */
export const isRequiredInput = (input: Defaulted & { readonly type: GraphQLInputType }): boolean => isNonNullType(input.type) && !hasDefault(input);

/**
 * The type a value written for an argument or input field is checked against: nullable where the schema has a default,
 * since a value that turns out `undefined` leaves the argument out and the server fills in the default. GraphQL takes a
 * nullable variable there (`on: Boolean! = true` with `$on: Boolean`), and a variable that is not sent is that default.
 */
export const positionType = (input: Defaulted & { readonly type: GraphQLInputType }): GraphQLInputType =>
  isNonNullType(input.type) && hasDefault(input) ? input.type.ofType : input.type;

/** A default's value as JSON would carry it, or undefined where there is none. */
export function defaultOf(input: Defaulted): unknown {
  const given = input.default as { readonly literal?: ConstValueNode; readonly value?: unknown } | undefined;
  if (given?.literal) return valueFromASTUntyped(given.literal);
  if (given && 'value' in given) return given.value;
  return input.defaultValue;
}

/**
 * The defaults the schema gives a field's arguments, by path (`limit`, `filter.status`): an argument's own, and those of
 * the fields of an input object it takes (not inside lists). Undefined where it gives none.
 */
export function argumentDefaults(args: readonly GraphQLArgument[]): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const visit = (path: string, input: Defaulted & { readonly type: GraphQLInputType }, seen: ReadonlySet<string>) => {
    const value = defaultOf(input);
    if (value !== undefined) out[path] = value;
    const type = getNullableType(input.type);
    if (!isInputObjectType(type) || seen.has(type.name)) return;
    const inner = new Set(seen).add(getNamedType(type).name);
    for (const field of Object.values(type.getFields())) visit(`${path}.${field.name}`, field, inner);
  };
  for (const arg of args) visit(arg.name, arg, new Set());
  return Object.keys(out).length ? out : undefined;
}
