import { readFileSync } from 'node:fs';
import {
  buildClientSchema,
  buildSchema,
  getIntrospectionQuery,
  printSchema,
  type IntrospectionQuery,
  getNamedType,
  getNullableType,
  isAbstractType,
  isCompositeType,
  isEnumType,
  isInterfaceType,
  isListType,
  isObjectType,
  isSpecifiedScalarType,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';

/** `@defer` as graphql-js 17 declares it: what `later: 'defer'` adds to an SDL without it. */
export const DEFER_DIRECTIVE = 'directive @defer(if: Boolean! = true, label: String) on FRAGMENT_SPREAD | INLINE_FRAGMENT';

/** Schema lookups the analyzer needs, memoized by type name. */
export class SchemaModel {
  readonly schema: GraphQLSchema;
  readonly queryType: string | undefined;
  readonly mutationType: string | undefined;
  readonly subscriptionType: string | undefined;
  private possible = new Map<string, readonly string[]>();
  private names: Set<string> | undefined;

  constructor(schema: GraphQLSchema) {
    this.schema = schema;
    this.queryType = schema.getQueryType()?.name;
    this.mutationType = schema.getMutationType()?.name;
    this.subscriptionType = schema.getSubscriptionType()?.name;
  }

  static fromSDL(sdl: string): SchemaModel {
    return new SchemaModel(buildSchema(sdl, { assumeValidSDL: false }));
  }

  /**
   * `later: 'defer'` (the config's): the server answers `@defer` although its SDL does not
   * declare it, so the directive is declared here (documents are validated with it).
   */
  static fromFiles(files: readonly string[], later?: 'defer'): SchemaModel {
    const sdl = files.map((file) => readFileSync(file, 'utf8')).join('\n\n');
    const model = SchemaModel.fromSDL(later === 'defer' && !/\bdirective\s+@defer\b/.test(sdl) ? `${sdl}\n\n${DEFER_DIRECTIVE}\n` : sdl);
    return model;
  }

  /** Whether documents can ask for a response in parts: the schema has `@defer` (the SDL's, or the config's `later: 'defer'`). */
  get canDefer(): boolean {
    return !!this.schema.getDirective('defer');
  }

  type(name: string): GraphQLNamedType | undefined {
    return this.schema.getType(name) ?? undefined;
  }

  isComposite(name: string): boolean {
    const type = this.type(name);
    return !!type && isCompositeType(type);
  }

  isAbstract(name: string): boolean {
    const type = this.type(name);
    return !!type && isAbstractType(type);
  }

  /** Concrete object types a composite type can resolve to, sorted by name. */
  possibleTypes(name: string): readonly string[] {
    let result = this.possible.get(name);
    if (!result) {
      const type = this.type(name);
      if (type && isObjectType(type)) result = [type.name];
      else if (type && isAbstractType(type)) {
        result = this.schema.getPossibleTypes(type).map((t) => t.name).sort();
      } else result = [];
      this.possible.set(name, result);
    }
    return result;
  }

  /** Field definition on an object or interface type. Unions have no fields. */
  field(typeName: string, fieldName: string): GraphQLField<unknown, unknown> | undefined {
    const type = this.type(typeName);
    if (type && (isObjectType(type) || isInterfaceType(type))) return type.getFields()[fieldName];
    return undefined;
  }

  /** Whether any object or interface type has a field of this name; a cheap filter. */
  isFieldName(name: string): boolean {
    if (!this.names) {
      this.names = new Set(['__typename']);
      for (const type of Object.values(this.schema.getTypeMap())) {
        if (isObjectType(type) || isInterfaceType(type)) for (const field of Object.keys(type.getFields())) this.names.add(field);
      }
    }
    return this.names.has(name);
  }

  /** Name of the composite type a field returns, if it returns one. */
  compositeFieldType(field: GraphQLField<unknown, unknown>): string | undefined {
    const named = getNamedType(field.type);
    return isCompositeType(named) ? named.name : undefined;
  }

  /**
   * Whether a field's generated TypeScript type is a primitive: a built-in scalar or an
   * enum. Custom scalars are typed as configured, which may be anything.
   */
  isPrimitiveField(field: GraphQLField<unknown, unknown>): boolean {
    const named = getNamedType(field.type);
    return isEnumType(named) || isSpecifiedScalarType(named);
  }

  /**
   * Find the type condition that describes a set of concrete object types: the type
   * itself for a single object type, otherwise the tightest abstract type covering them.
   */
  typeConditionFor(typenames: readonly string[], hint?: string): string | undefined {
    if (typenames.length === 1) return typenames[0];
    if (!typenames.length) return undefined;
    const covers = (name: string) => {
      const possible = this.possibleTypes(name);
      return typenames.every((t) => possible.includes(t));
    };
    if (hint && this.isAbstract(hint) && covers(hint)) return hint;
    let best: string | undefined;
    let bestSize = Infinity;
    for (const type of Object.values(this.schema.getTypeMap())) {
      if (!isAbstractType(type) || !covers(type.name)) continue;
      const size = this.possibleTypes(type.name).length;
      if (size < bestSize || (size === bestSize && best !== undefined && type.name < best)) {
        best = type.name;
        bestSize = size;
      }
    }
    return best;
  }
}

/**
 * Why a `Query` field cannot read an object of `type` again by its key (`refetch` in the
 * config, and `node(id:)`): undefined when it can. It must return the type (or one it
 * may be), and each of its arguments must be a field of the type without arguments, of
 * the same type, which the field's value is then read from.
 */
export function refetchProblem(model: SchemaModel, type: string, name: string): string | undefined {
  const query = model.queryType;
  if (!model.type(type)) return `there is no type ${type} in the schema.`;
  const field = query ? model.field(query, name) : undefined;
  if (!field) return `${query ?? 'the schema'} has no field "${name}".`;
  const returned = getNamedType(field.type).name;
  if (returned !== type && !model.possibleTypes(returned).includes(type) && !model.possibleTypes(type).every((one) => model.possibleTypes(returned).includes(one))) {
    return `${query}.${name} returns ${String(field.type)}, not ${type}.`;
  }
  if (isListType(getNullableType(field.type))) return `${query}.${name} returns a list, ${String(field.type)}, not one ${type}.`;
  if (!field.args.length) return `${query}.${name} takes no arguments, so it cannot read the ${type} a list belongs to by its key.`;
  for (const arg of field.args) {
    const own = model.field(type, arg.name);
    if (!own || own.args.length) return `${query}.${name} takes "${arg.name}", and ${type} has no field "${arg.name}" to take it from.`;
    if (getNamedType(own.type).name !== getNamedType(arg.type).name) {
      return `${query}.${name} takes "${arg.name}" as ${String(arg.type)}, and ${type}.${arg.name} is ${String(own.type)}.`;
    }
  }
  return undefined;
}

/**
 * The SDL of a GraphQL endpoint, by introspection (`nogql init --schema <url>`). The headers
 * are sent with the request and kept nowhere else.
 */
export async function introspectSchema(url: string, headers: Readonly<Record<string, string>> = {}): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/graphql-response+json, application/json', ...headers },
      body: JSON.stringify({ query: getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true }), operationName: 'IntrospectionQuery' }),
    });
  } catch (error) {
    throw new Error(`nogql: could not reach ${url} to introspect its schema: ${(error as Error).cause instanceof Error ? ((error as Error).cause as Error).message : (error as Error).message}.`);
  }
  const text = await response.text();
  let body: { data?: IntrospectionQuery | null; errors?: readonly { message: string }[] } | undefined;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const auth = response.status === 401 || response.status === 403
    ? ' If the endpoint needs a header, pass it: --header "Authorization: Bearer $TOKEN" (read from your environment; nogql writes it nowhere).'
    : '';
  if (!body?.data) {
    const why = body?.errors?.length ? body.errors.map((error) => error.message).join('; ') : `HTTP ${response.status}${body ? '' : ', not a GraphQL response'}`;
    throw new Error(`nogql: introspecting ${url} failed: ${why}.${auth}`);
  }
  return `${printSchema(buildClientSchema(body.data))}\n`;
}
