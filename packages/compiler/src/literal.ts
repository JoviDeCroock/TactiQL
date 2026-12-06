import { astFromValue, print, type GraphQLInputType } from 'graphql';
import type { ArgValue, JsLiteral } from './ir.ts';

/** JavaScript truthiness of a value known at compile time. */
export function truthy(value: JsLiteral | undefined): boolean {
  return !!value;
}

/**
 * A JavaScript value as a GraphQL constant of the given input type, or undefined when
 * the value does not fit the type (the type checker normally rules that out).
 */
export function literalToValue(value: JsLiteral, type: GraphQLInputType): ArgValue | undefined {
  try {
    const node = astFromValue(value, type);
    return node ? { kind: 'constant', text: print(node) } : undefined;
  } catch {
    return undefined;
  }
}
