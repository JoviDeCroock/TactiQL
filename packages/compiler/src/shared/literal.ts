/**
 * JavaScript literals as GraphQL argument values, by the argument's type.
 */
import {
  astFromValue,
  getNullableType,
  isEnumType,
  isInputObjectType,
  isListType,
  isScalarType,
  print,
  type GraphQLInputType,
} from 'graphql';
import type { ArgValue, JsLiteral } from '../ir.ts';
import { isRequiredInput } from '../schema/schema-defaults.ts';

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
 * Some valid value of an input type, for a variable whose value does not matter
 * because nothing reads the field it is for (the guard around the read does not
 * hold). Undefined for a custom scalar, whose valid values are not known. Field
 * arguments send it as a variable default (`literalToValue`), fragment-argument
 * bindings as JavaScript source (`JSON.stringify`).
 */
export function placeholderFor(type: GraphQLInputType, depth = 0): JsLiteral | undefined {
  if (depth > 8) return undefined;
  const inner = getNullableType(type) as GraphQLInputType;
  if (isListType(inner)) return [];
  if (isEnumType(inner)) return inner.getValues()[0]?.name;
  if (isInputObjectType(inner)) {
    const fields: Record<string, JsLiteral> = {};
    for (const field of Object.values(inner.getFields())) {
      if (!isRequiredInput(field)) continue;
      const value = placeholderFor(field.type, depth + 1);
      if (value === undefined) return undefined;
      fields[field.name] = value;
    }
    return fields;
  }
  if (isScalarType(inner)) {
    switch (inner.name) {
      case 'Int':
      case 'Float':
        return 0;
      case 'String':
      case 'ID':
        return '';
      case 'Boolean':
        return false;
    }
  }
  return undefined;
}

/** A text as a single-quoted JavaScript string. */
export const quote = (text: string): string => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
