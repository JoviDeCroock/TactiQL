/**
 * Whether an argument, input field or directive argument of the schema has a default. graphql 17 keeps a
 * default written in SDL, or read from introspection (which the compiler prints to SDL), in `default`, as
 * `{ literal }` or `{ value }`; one given in code (`defaultValue: 3`) stays in `defaultValue`. Every place
 * that asks whether a value must be given asks this, not one of the two.
 */
import { isNonNullType, type GraphQLInputType } from 'graphql';

/** The two places graphql keeps a default in. */
export interface Defaulted {
  readonly default?: unknown;
  readonly defaultValue?: unknown;
}

export const hasDefault = (input: Defaulted): boolean => input.default !== undefined || input.defaultValue !== undefined;

/** Whether a value must be given: non-null, without a default. */
export const isRequiredInput = (input: Defaulted & { readonly type: GraphQLInputType }): boolean => isNonNullType(input.type) && !hasDefault(input);
