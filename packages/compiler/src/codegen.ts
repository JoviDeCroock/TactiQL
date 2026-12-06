import {
  getNamedType,
  getNullableType,
  isCompositeType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputType,
  type GraphQLOutputType,
} from 'graphql';
import { identityFields } from './optimistic.ts';
import type { SchemaModel } from './schema.ts';

export interface CodegenOptions {
  /** Module that provides the runtime `startQuery` implementation. */
  runtime: string;
  /** TypeScript types for custom scalars, e.g. `{ DateTime: 'string' }`. */
  scalars?: Record<string, string> | undefined;
  /** The `keyFields` config: what finds an object of an optimistic value on screen (`id` when empty or left out). */
  keyFields?: readonly string[] | undefined;
}

const BUILTIN_SCALARS: Record<string, string> = {
  ID: 'string',
  String: 'string',
  Int: 'number',
  Float: 'number',
  Boolean: 'boolean',
};

/** Names of the entry points the generated module exports per root operation type. */
export const START_QUERY = 'startQuery';
export const START_PAGES = 'startPages';
export const REFETCH = 'refetch';
export const ERRORS_OF = 'errorsOf';
export const IS_STALE = 'isStale';
export const USE_ACTION = 'useAction';
export const QUERY_BOUNDARY = 'QueryBoundary';
export const START_MUTATION = 'startMutation';
export const START_SUBSCRIPTION = 'startSubscription';

/**
 * Generated interfaces of the executors `startMutation()` / `startSubscription()` return.
 * GraphQL names cannot start with `$`, so these never clash with schema types.
 */
export const MUTATION_EXECUTOR = '$Mutation';
export const SUBSCRIPTION_EXECUTOR = '$Subscription';

function doc(description: string | null | undefined, deprecation: string | null | undefined, indent: string): string {
  const lines: string[] = [];
  if (description) lines.push(...description.trim().split('\n'));
  if (deprecation) lines.push(`@deprecated ${deprecation}`);
  if (!lines.length) return '';
  const safe = lines.map((line) => line.replace(/\*\//g, '*\\/'));
  if (safe.length === 1) return `${indent}/** ${safe[0]} */\n`;
  return `${indent}/**\n${safe.map((line) => `${indent} * ${line}`).join('\n')}\n${indent} */\n`;
}

/**
 * Generates the TypeScript module users write their selections against. Object types
 * become interfaces, abstract types become unions of their concrete types (so that
 * `__typename` checks narrow them), and fields with arguments become methods.
 */
export function generateSchemaModule(model: SchemaModel, options: CodegenOptions): string {
  const scalars = { ...BUILTIN_SCALARS, ...options.scalars };

  const scalar = (name: string) => scalars[name] ?? 'unknown';

  const output = (type: GraphQLOutputType, nullable = true): string => {
    if (isNonNullType(type)) return output(type.ofType, false);
    let text: string;
    if (isListType(type)) {
      const inner = output(type.ofType);
      text = `readonly ${inner.includes(' ') ? `(${inner})` : inner}[]`;
    } else if (isScalarType(type)) {
      text = scalar(type.name);
    } else {
      text = type.name;
    }
    return nullable ? `${text} | null` : text;
  };

  const input = (type: GraphQLInputType, nullable = true): string => {
    if (isNonNullType(type)) return input(type.ofType, false);
    let text: string;
    if (isListType(type)) {
      const inner = input(type.ofType);
      text = `readonly ${inner.includes(' ') ? `(${inner})` : inner}[]`;
    } else if (isScalarType(type)) {
      text = scalar(type.name);
    } else {
      text = type.name;
    }
    return nullable ? `${text} | null` : text;
  };

  const isOptionalInput = (arg: { type: GraphQLInputType; defaultValue?: unknown; default?: unknown }) =>
    !isNonNullType(arg.type) || arg.defaultValue !== undefined || arg.default !== undefined;

  const args = (list: readonly GraphQLArgument[]): string => {
    const members = list.map((arg) => `${arg.name}${isOptionalInput(arg) ? '?' : ''}: ${input(arg.type)}`);
    const optional = list.every(isOptionalInput);
    return `args${optional ? '?' : ''}: { ${members.join('; ')} }`;
  };

  /**
   * The parameter list of an executor method: the field's arguments (when it has any)
   * come first, then whatever `extra` the executor takes.
   */
  const executorParams = (def: GraphQLField<unknown, unknown>, extra: string[], argsRequired = false): string => {
    if (!def.args.length) return extra.join(', ');
    let first = args(def.args);
    // A required parameter cannot follow an optional one.
    if (argsRequired && first.startsWith('args?: ')) first = `args: ${first.slice('args?: '.length)} | undefined`;
    return [first, ...extra].join(', ');
  };

  // The optimistic value of a mutation is typed per type its result can reach, so a
  // missing id, a field that is not there or a list of objects is a type error before
  // the compiler says so. A list of scalars is a plain value, replaced whole: typed as
  // the field is. Types without key fields cannot be found on screen: left out.
  const optimistic = new Map<string, string | undefined>();
  const optimisticType = (name: string): string | undefined => {
    if (optimistic.has(name)) return optimistic.get(name);
    const alias = `$Optimistic${name}`;
    optimistic.set(name, alias);
    let text: string | undefined;
    const type = model.schema.getType(name);
    if (isObjectType(type)) {
      const keys = identityFields(model, options.keyFields ?? [], name);
      if (keys.length) {
        const members = [`readonly __typename?: '${name}'`];
        for (const def of Object.values(type.getFields())) {
          if (def.args.length) continue;
          const named = getNamedType(def.type);
          let value: string | undefined;
          if (isCompositeType(named)) {
            const nested = isListType(getNullableType(def.type)) ? undefined : optimisticType(named.name);
            value = nested && (isNonNullType(def.type) ? nested : `${nested} | null`);
          } else {
            value = output(def.type);
          }
          if (value) members.push(`readonly ${def.name}${keys.includes(def.name) ? '' : '?'}: ${value}`);
        }
        text = `{ ${members.join('; ')} }`;
      }
    } else {
      const members = model.possibleTypes(name).flatMap((member) => {
        const each = optimisticType(member);
        return each ? [`(${each} & { readonly __typename: '${member}' })`] : [];
      });
      if (members.length) text = members.join(' | ');
    }
    if (!text) {
      optimistic.set(name, undefined);
      return undefined;
    }
    optimisticTypes += `type ${alias} = ${text};
`;
    return alias;
  };
  let optimisticTypes = '';

  const mutationField = (def: GraphQLField<unknown, unknown>): string => {
    const comment = doc(def.description, def.deprecationReason, '  ');
    const named = getNamedType(def.type);
    const value = isCompositeType(named) && !isListType(getNullableType(def.type)) ? optimisticType(named.name) : undefined;
    const params = executorParams(def, [`options?: $MutationOptions${value ? `<${value}>` : ''}`]);
    // A schema type may be called `Promise`; the global one is meant.
    return `${comment}  ${def.name}(${params}): globalThis.Promise<${output(def.type)}>;\n`;
  };

  const subscriptionField = (def: GraphQLField<unknown, unknown>): string => {
    const comment = doc(def.description, def.deprecationReason, '  ');
    // `undefined` means "no event yet", so it stays apart from a nullable payload.
    const event = output(def.type);
    const latest = executorParams(def, ['options?: $SubscriptionOptions']);
    // The type parameter starts with `$`, so it cannot shadow a schema type (`enum R`).
    const reducer = `reducer: (previous: $R | undefined, event: ${event}) => $R`;
    const folded = executorParams(def, [reducer, 'options?: $SubscriptionOptions'], true);
    // The reducer overload comes first: it only matches when a function is passed.
    return (
      `${comment}  ${def.name}<$R>(${folded}): $R | undefined;\n` +
      `${comment}  ${def.name}(${latest}): ${event} | undefined;\n`
    );
  };

  const field = (def: GraphQLField<unknown, unknown>): string => {
    const comment = doc(def.description, def.deprecationReason, '  ');
    if (def.args.length) return `${comment}  ${def.name}(${args(def.args)}): ${output(def.type)};\n`;
    return `${comment}  readonly ${def.name}: ${output(def.type)};\n`;
  };

  let out = '';
  out += '/* eslint-disable */\n';
  out += '// Generated by nogql. Do not edit: changes are overwritten when the schema changes.\n';
  // Only what the schema has is imported, so a query-only schema needs nothing more
  // from the runtime than `startQuery`.
  const runtime = JSON.stringify(options.runtime);
  const mutationType = model.schema.getMutationType();
  const subscriptionType = model.schema.getSubscriptionType();
  const entries = [`${START_QUERY} as $${START_QUERY}`];
  const optionTypes: string[] = [];
  entries.push(`${USE_ACTION} as $${USE_ACTION}`);
  if (model.queryType) {
    entries.push(`${START_PAGES} as $${START_PAGES}`, `${REFETCH} as $${REFETCH}`, `${ERRORS_OF} as $${ERRORS_OF}`, `${IS_STALE} as $${IS_STALE}`);
    optionTypes.push(
      'Pages as $Pages',
      'PagesOptions as $PagesOptions',
      'QueryErrorEntry as $QueryErrorEntry',
      'QueryOptions as $QueryOptions',
      'RefetchOptions as $RefetchOptions',
    );
  }
  if (mutationType) {
    entries.push(`${START_MUTATION} as $${START_MUTATION}`);
    optionTypes.push('MutationOptions as $MutationOptions');
  }
  if (subscriptionType) {
    entries.push(`${START_SUBSCRIPTION} as $${START_SUBSCRIPTION}`);
    optionTypes.push('SubscriptionOptions as $SubscriptionOptions');
  }
  out += `import { ${entries.join(', ')} } from ${runtime};\n`;
  if (optionTypes.length) out += `import type { ${optionTypes.join(', ')} } from ${runtime};\n`;
  if (model.queryType) {
    out += '\n/** Suspense and an error boundary in one: `<QueryBoundary pending={...} fallback={(error, retry) => ...}>`. */\n';
    out += `export { ${QUERY_BOUNDARY} } from ${runtime};\n`;
  }
  out += '\n/**\n';
  out += ' * Runs an async function (a mutation, say) and tracks it: `const [run, pending, error] = useAction(fn)`.\n';
  out += ' * `run` resolves to what `fn` returned, or `undefined` when it failed; it never rejects.\n';
  out += ' */\n';
  out += `export const ${USE_ACTION}: typeof $${USE_ACTION} = $${USE_ACTION};\n`;
  out += '\n';

  const types = Object.values(model.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const type of types) {
    if (isScalarType(type)) continue;
    out += doc(type.description, undefined, '');
    if (isObjectType(type)) {
      out += `export interface ${type.name} {\n  readonly __typename: '${type.name}';\n`;
      for (const def of Object.values(type.getFields())) out += field(def);
      out += '}\n\n';
    } else if (isInterfaceType(type) || isUnionType(type)) {
      const members = model.possibleTypes(type.name);
      out += `export type ${type.name} = ${members.length ? members.join(' | ') : 'never'};\n\n`;
    } else if (isEnumType(type)) {
      const values = type.getValues().map((value) => `'${value.name}'`);
      out += `export type ${type.name} = ${values.length ? values.join(' | ') : 'never'};\n\n`;
    } else if (isInputObjectType(type)) {
      out += `export interface ${type.name} {\n`;
      for (const def of Object.values(type.getFields())) {
        out += doc(def.description, def.deprecationReason, '  ');
        out += `  readonly ${def.name}${isOptionalInput(def) ? '?' : ''}: ${input(def.type)};\n`;
      }
      out += '}\n\n';
    }
  }

  if (model.queryType) {
    const query = model.queryType;
    out += '/**\n';
    out += ' * Starts a query. Read fields off the returned object like plain data: the nogql\n';
    out += ' * compiler follows what you read and builds the GraphQL operation from it.\n';
    out += ' */\n';
    out += `export const ${START_QUERY}: (options?: $QueryOptions) => ${query} = $startQuery as never;\n`;
    // A schema type called `Pages` keeps its name; the runtime's type is then only `$Pages`.
    const pages = model.schema.getType('Pages') ? '$Pages' : 'Pages';
    if (pages === 'Pages') {
      out += '\n/** What `startPages()` returns: the pages loaded so far, and how to load the next one. */\n';
      out += 'export type Pages<T> = $Pages<T>;\n';
    }
    // The page function is inferred whole, so its parameter gets its type from its
    // annotation or default (`offset = 0`); a type parameter for it would be `unknown`.
    out += '\n/** The page parameter of a `startPages()` page function, with its default applied. */\n';
    out += 'type $PageParam<F> = F extends (query: never, param: infer P) => unknown ? Exclude<P, undefined> : undefined;\n';
    out += '\n/**\n';
    out += ' * Reads one list page by page. `page` reads one page from its query, given the page\n';
    out += " * parameter (the first page gets the parameter's default); `next` returns the parameter\n";
    out += ' * of the page after a page, or `null` or `undefined` when there is none. Write both inline.\n';
    out += ' */\n';
    out += `export const ${START_PAGES}: <F extends (query: ${query}) => unknown>(page: F, next: (page: ReturnType<F>, param: $PageParam<F>) => ` +
      `$PageParam<F> | null | undefined, options?: $PagesOptions) => ${pages}<ReturnType<F>> = $${START_PAGES} as never;\n`;
    out += '\n/**\n';
    out += ' * Runs what `startQuery()` or `startPages()` returned again, keeping the data on screen\n';
    out += ' * until the fresh data is in. Call it from an event handler or an effect.\n';
    out += ' */\n';
    out += `export const ${REFETCH}: (target: ${query} | ${pages}<unknown>, options?: $RefetchOptions) => globalThis.Promise<void> = $${REFETCH} as never;\n`;
    out += '\n/**\n';
    out += ' * The GraphQL errors of the result the data of a query (or the pages of a feed) came from, by field\n';
    out += ' * names. Only for a query started with `{ partial: true }`: without it, a result with errors throws.\n';
    out += ' */\n';
    out += `export const ${ERRORS_OF}: (target: ${query} | ${pages}<unknown>) => readonly $QueryErrorEntry[] = $${ERRORS_OF} as never;\n`;
    out += '\n/** Whether a query started with `{ keepPrevious: true }` shows the data of earlier arguments while new data loads. */\n';
    out += `export const ${IS_STALE}: (target: ${query} | ${pages}<unknown>) => boolean = $${IS_STALE} as never;\n`;
  }

  if (mutationType) {
    out += `\n/** Runs mutations: \`await mutation.field(args)\`. What you read from the result is selected. */\n`;
    out += `export interface ${MUTATION_EXECUTOR} {\n`;
    for (const def of Object.values(mutationType.getFields())) out += mutationField(def);
    out += '}\n\n';
    if (optimisticTypes) {
      out += '/** What `optimistic` takes per object: its key fields, and the fields to show while the mutation runs. */\n';
      out += `${optimisticTypes}\n`;
    }
    out += '/**\n';
    out += ' * Returns the mutation executor. Call it while rendering and run mutations with it\n';
    out += ' * later, e.g. in an event handler; every call site is one GraphQL mutation.\n';
    out += ' */\n';
    out += `export const ${START_MUTATION}: () => ${MUTATION_EXECUTOR} = $${START_MUTATION} as never;\n`;
  }

  if (subscriptionType) {
    out += '\n/**\n';
    out += ' * Subscribes while rendering: returns the latest event (`undefined` until the first one\n';
    out += ' * arrives), or what a reducer folds the events into. Calls follow the rules of hooks.\n';
    out += ' */\n';
    out += `export interface ${SUBSCRIPTION_EXECUTOR} {\n`;
    for (const def of Object.values(subscriptionType.getFields())) out += subscriptionField(def);
    out += '}\n\n';
    out += '/** Returns the subscription executor; every call site is one GraphQL subscription. */\n';
    out += `export const ${START_SUBSCRIPTION}: () => ${SUBSCRIPTION_EXECUTOR} = $${START_SUBSCRIPTION} as never;\n`;
  }

  return out;
}
