import { astFromValue, isEnumType, isListType, isNonNullType, isScalarType, print, type GraphQLInputType } from 'graphql';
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

/**
 * A GraphQL constant of a type that a variable can default to when the value it is
 * computed from is not there (its guard does not hold, so nothing reads the field).
 * Undefined for types without an obvious value (input objects, custom scalars).
 */
export function placeholderFor(type: GraphQLInputType): string | undefined {
  const inner = isNonNullType(type) ? type.ofType : type;
  if (isListType(inner)) return '[]';
  if (isEnumType(inner)) return inner.getValues()[0]?.name;
  if (isScalarType(inner)) {
    switch (inner.name) {
      case 'Int':
      case 'Float':
        return '0';
      case 'String':
      case 'ID':
        return '""';
      case 'Boolean':
        return 'false';
    }
  }
  return undefined;
}
