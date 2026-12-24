/**
 * Generates the module a project imports its API from: types of the schema, `api`, enums and
 * scalars.
 */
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
import { identityFields } from '../analysis/optimistic.ts';
import { operationDirectivesOf } from './directives.ts';
import { isRequiredInput } from './schema-defaults.ts';
import type { SchemaModel } from './schema.ts';

export interface CodegenOptions {
  /** Module that provides the runtime `startQuery` implementation. */
  runtime: string;
  /** TypeScript types for custom scalars, e.g. `{ DateTime: 'string' }`. */
  scalars?: Record<string, string> | undefined;
  /** The `keyFields` config: what finds an object of an optimistic value on screen (`id` when empty or left out). */
  keyFields?: readonly string[] | undefined;
  /** The `keys` config: a type's own key fields, or `null` for none. */
  keys?: Readonly<Record<string, readonly string[] | null>> | undefined;
  /** The `signals` config: `connect` comes from the signals entry, and its api has `live`. */
  signals?: boolean | undefined;
  /** The `operationDirectives` config: `connect` takes their values as `directives`. */
  operationDirectives?: Readonly<Record<string, readonly string[]>> | undefined;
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
export const IS_REFRESHING = 'isRefreshing';
export const USE_ACTION = 'useAction';
export const QUERY_BOUNDARY = 'QueryBoundary';
/** A `QueryBoundary` whose children's data may arrive after the rest: a part of one response (`@defer`). */
export const LATER = 'Later';
export const START_MUTATION = 'startMutation';
export const START_SUBSCRIPTION = 'startSubscription';
export const DEFINE_QUERY = 'defineQuery';
export const DEFINE_PAGES = 'definePages';
export const CONNECT = 'connect';

/** The runtime without a view library: the generated module then has definitions and `connect`, and no hooks. */
export const CORE_RUNTIME = '@tactiql/runtime';

/** The entry whose `connect` also has `live` (queries as signals), with `signals: true`. */
export const SIGNALS_RUNTIME = '@tactiql/runtime/signals';
export const LIVE = 'live';

/** Whether a runtime module provides the hooks (`startQuery()` and the rest). */
export const hasHooks = (runtime: string): boolean => runtime !== CORE_RUNTIME;

/**
 * Generated interfaces of the executors `startMutation()` / `startSubscription()` return.
 * GraphQL names cannot start with `$`, so these never clash with schema types.
 */
export const MUTATION_EXECUTOR = '$Mutation';
export const SUBSCRIPTION_EXECUTOR = '$Subscription';
/** The subscription executor of `connect(client)`: each call returns an async iterable of events. */
export const SUBSCRIPTION_STREAM = '$SubscriptionStream';
/** What `defineQuery()` returns, and what `connect(client)` returns. */
export const QUERY_DEFINITION = '$QueryDefinition';
/** What `definePages()` returns. */
export const PAGES_DEFINITION = '$PagesDefinition';
/** What `definePages()` returns for a list read from its end (`{ previous }`). */
export const PREVIOUS_PAGES_DEFINITION = '$PreviousPagesDefinition';
export const API = '$Api';
export const SESSION_API = '$SessionApi';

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
 * The inline type of a field's arguments, `{ size?: number; px?: number }`. With a deprecated argument, one member a
 * line and the deprecation above it as JSDoc: TypeScript takes a member's JSDoc only from the lines before it, and then
 * strikes the argument through where a call writes it (`avatar({ px: 24 })`). Members at `indent` and two more.
 */
function argumentsType<A extends { readonly deprecationReason?: string | null | undefined }>(list: readonly A[], member: (arg: A) => string, indent: string): string {
  if (!list.some((arg) => arg.deprecationReason != null)) return `{ ${list.map(member).join('; ')} }`;
  const lines = list.flatMap((arg) => [
    ...(arg.deprecationReason != null ? [`${indent}  /** @deprecated ${arg.deprecationReason.replace(/\s*\n\s*/g, ' ').replace(/\*\//g, '*\\/')} */`] : []),
    `${indent}  ${member(arg)};`,
  ]);
  return `{\n${lines.join('\n')}\n${indent}}`;
}

/**
 * The custom scalars of a schema that `scalars` gives no TypeScript type: the generated
 * module types them `unknown` until it does. One whose name starts with `_` is the server's own
 * (federation's `_Any`, `_FieldSet`), which an app does not read or send.
 */
export function unconfiguredScalars(model: SchemaModel, scalars: Readonly<Record<string, string>> | undefined): string[] {
  return Object.values(model.schema.getTypeMap())
    .filter((type) => isScalarType(type) && !type.name.startsWith('_') && !(type.name in BUILTIN_SCALARS) && !(scalars && Object.hasOwn(scalars, type.name)))
    .map((type) => type.name)
    .sort();
}

/** The one-line hint `tactiql codegen` prints for them. */
export function scalarsHint(names: readonly string[]): string | undefined {
  if (!names.length) return undefined;
  return `Custom scalars typed unknown: ${names.join(', ')}. Give them TypeScript types with "scalars" in the tactiql config: ` +
    `scalars: { ${names[0]}: 'string' }.`;
}

/**
 * The runtime's options of a call that sends an operation, with their type parameters: with
 * operation directives in the config, each takes the values for that call (`directives`), typed
 * from the generated `$Directives`.
 */
const OWN_OPTIONS = ['QueryOptions', 'PagesOptions', 'FetchOptions', 'MutationOptions', 'SubscriptionOptions', 'StreamOptions', 'LiveOptions'] as const;
const OWN_PARAMETERS: Readonly<Record<(typeof OWN_OPTIONS)[number], readonly [declared: string, passed: string]>> = {
  QueryOptions: ['', ''],
  PagesOptions: ['', ''],
  FetchOptions: ['', ''],
  MutationOptions: ['<O = never, T extends string = string, P = never, R extends $EntityRef<T> = $EntityRef<T>>', '<O, T, P, R>'],
  SubscriptionOptions: ['<T extends string = string>', '<T>'],
  StreamOptions: ['<T extends string = string>', '<T>'],
  LiveOptions: ['', ''],
};

/**
 * Generates the TypeScript module users write their selections against. Object types
 * become aliases of object types (`type Todo = { ... }`), abstract types become unions of their concrete types (so that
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

  const isOptionalInput = (arg: Parameters<typeof isRequiredInput>[0]) => !isRequiredInput(arg);

  const args = (list: readonly GraphQLArgument[]): string => {
    const optional = list.every(isOptionalInput);
    return `args${optional ? '?' : ''}: ${argumentsType(list, (arg) => `${arg.name}${isOptionalInput(arg) ? '?' : ''}: ${input(arg.type)}`, '  ')}`;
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
  // the field is. A type without key fields (a payload) cannot be found on screen: only
  // its objects that lead to ones with keys can be written, none of its own values.
  const optimistic = new Map<string, string | undefined>();
  const optimisticType = (name: string): string | undefined => {
    if (optimistic.has(name)) return optimistic.get(name);
    const alias = `$Optimistic${name}`;
    optimistic.set(name, alias);
    let text: string | undefined;
    const type = model.schema.getType(name);
    if (isObjectType(type)) {
      const keys = identityFields(model, options.keyFields ?? [], name, options.keys);
      const members = [`readonly __typename?: '${name}'`];
      for (const def of Object.values(type.getFields())) {
        const named = getNamedType(def.type);
        let value: string | undefined;
        if (keys.length && (def.args.length || (isCompositeType(named) && keyless(named.name)))) {
          // Under an object with key fields: a list or object of a type without them is a value (a
          // list replaced whole, an object patched), and so is a field with arguments, the same for
          // every set of them or a function of each.
          value = def.args.length && isCompositeType(named) && !keyless(named.name) ? undefined : valueOf(def);
        } else if (def.args.length) {
          continue;
        } else if (isCompositeType(named)) {
          const nested = isListType(getNullableType(def.type)) ? undefined : optimisticType(named.name);
          // `null` over a payload's object says nothing about objects on screen.
          value = nested && (isNonNullType(def.type) || !keys.length ? nested : `${nested} | null`);
        } else if (keys.length) {
          value = output(def.type);
        }
        if (value) members.push(`readonly ${def.name}${keys.includes(def.name) ? '' : '?'}: ${value}`);
      }
      // A payload that leads to no object with keys takes no optimistic value.
      if (keys.length || members.length > 1) text = `{ ${members.join('; ')} }`;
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
  /** Whether no type a value of `name` can be has key fields. */
  const keyless = (name: string) =>
    (isObjectType(model.schema.getType(name)) ? [name] : model.possibleTypes(name))
      .every((member) => !identityFields(model, options.keyFields ?? [], member, options.keys).length);
  /**
   * A value written in an optimistic value under an object with key fields: a type without key
   * fields with every field optional (what the queries read of it is checked by the compiler), an
   * object with them as `optimistic` takes it. A field with arguments takes the value or a
   * function of its arguments (`reactors: (args) => ({ totalCount })`).
   */
  const values = new Map<string, string>();
  const valueType = (name: string): string => {
    const known = values.get(name);
    if (known) return known;
    const alias = `$OptimisticValue${name}`;
    values.set(name, alias);
    const type = model.schema.getType(name);
    let text: string;
    if (isObjectType(type)) {
      const members = [`readonly __typename?: '${name}'`];
      for (const def of Object.values(type.getFields())) members.push(`readonly ${def.name}?: ${valueOf(def)}`);
      text = `{ ${members.join('; ')} }`;
    } else {
      text = model.possibleTypes(name).map((member) => `(${valueType(member)} & { readonly __typename: '${member}' })`).join(' | ') || 'never';
    }
    optimisticTypes += `type ${alias} = ${text};
`;
    return alias;
  };
  const valueOf = (def: GraphQLField<unknown, unknown>): string => {
    const of = (type: GraphQLOutputType, nullable = true): string => {
      if (isNonNullType(type)) return of(type.ofType, false);
      let text: string;
      if (isListType(type)) {
        const inner = of(type.ofType);
        text = `readonly ${inner.includes(' ') ? `(${inner})` : inner}[]`;
      } else if (isCompositeType(type)) {
        text = keyless(type.name) ? valueType(type.name) : optimisticType(type.name) ?? valueType(type.name);
      } else {
        text = output(type, false);
      }
      return nullable ? `${text} | null` : text;
    };
    const value = of(def.type);
    if (!def.args.length) return value;
    return `${value} | ((${args(def.args).replace(/^args\?:/, 'args:')}) => ${value})`;
  };

  // The object types, by name, as mutation and subscription options name them.
  const objectTypes = Object.values(model.schema.getTypeMap())
    .filter((type) => isObjectType(type) && !type.name.startsWith('__') && type !== model.schema.getQueryType() &&
      type !== model.schema.getMutationType() && type !== model.schema.getSubscriptionType())
    .map((type) => type.name)
    .sort();
  /**
   * What a mutation that returns a scalar takes as its optimistic value: objects that say
   * their type, one or an array of them (`{ __typename: 'Todo', id, done: true }`).
   */
  let typedPatches = false;
  const typedPatch = (): string => {
    typedPatches = true;
    return '$OptimisticPatch | readonly $OptimisticPatch[]';
  };

  const mutationField = (def: GraphQLField<unknown, unknown>): string => {
    const comment = doc(def.description, def.deprecationReason, '  ');
    const named = getNamedType(def.type);
    const list = isListType(getNullableType(def.type));
    const value = isCompositeType(named) ? (list ? undefined : optimisticType(named.name)) : typedPatch();
    typedPatches = true;
    const params = executorParams(def, [`options?: $MutationOptions<${value ?? 'never'}, $Typename, $Patch | readonly $Patch[], $Ref>`]);
    // A schema type may be called `Promise`; the global one is meant.
    return `${comment}  ${def.name}(${params}): globalThis.Promise<${output(def.type)}>;\n`;
  };

  const subscriptionField = (def: GraphQLField<unknown, unknown>): string => {
    const comment = doc(def.description, def.deprecationReason, '  ');
    // `undefined` means "no event yet", so it stays apart from a nullable payload.
    const event = output(def.type);
    const latest = executorParams(def, ['options?: $SubscriptionOptions<$Typename>']);
    // The type parameter starts with `$`, so it cannot shadow a schema type (`enum R`).
    const reducer = `reducer: (previous: $R | undefined, event: ${event}) => $R`;
    const folded = executorParams(def, [reducer, 'options?: $SubscriptionOptions<$Typename>'], true);
    // The reducer overload comes first: it only matches when a function is passed.
    return (
      `${comment}  ${def.name}<$R>(${folded}): $R | undefined;\n` +
      `${comment}  ${def.name}(${latest}): ${event} | undefined;\n`
    );
  };

  // A non-null field whose arguments are all optional is also its value read without
  // arguments (`country.name`, `todo.comments.length`); a nullable one stays a method,
  // since `T & function` would lose its null.
  let optionalFields = false;
  const field = (def: GraphQLField<unknown, unknown>): string => {
    const comment = doc(def.description, def.deprecationReason, '  ');
    if (def.args.length && isNonNullType(def.type) && def.args.every(isOptionalInput)) {
      optionalFields = true;
      const members = argumentsType(def.args, (arg) => `${arg.name}?: ${input(arg.type)}`, '  ');
      return `${comment}  readonly ${def.name}: $Field<${output(def.type)}, ${members}>;\n`;
    }
    if (def.args.length) return `${comment}  ${def.name}(${args(def.args)}): ${output(def.type)};\n`;
    return `${comment}  readonly ${def.name}: ${output(def.type)};\n`;
  };

  let out = '';
  out += '/* eslint-disable */\n';
  out += '// Generated by tactiql. Do not edit: changes are overwritten when the schema changes.\n';
  // Only what the schema has is imported, so a query-only schema needs nothing more
  // from the runtime than `startQuery`. The runtime without a view library has no hooks.
  const runtime = JSON.stringify(options.runtime);
  const hooks = hasHooks(options.runtime);
  const mutationType = model.schema.getMutationType();
  const subscriptionType = model.schema.getSubscriptionType();
  const entries: string[] = [];
  const optionTypes: string[] = [];
  if (hooks) entries.push(`${START_QUERY} as $${START_QUERY}`, `${USE_ACTION} as $${USE_ACTION}`);
  if (model.queryType) {
    entries.push(`${DEFINE_QUERY} as $${DEFINE_QUERY}`, `${DEFINE_PAGES} as $${DEFINE_PAGES}`);
    optionTypes.push('FetchOptions as $FetchOptions', 'WatchState as $WatchState', 'Watching as $Watching');
    if (hooks) {
      entries.push(`${START_PAGES} as $${START_PAGES}`, `${REFETCH} as $${REFETCH}`, `${ERRORS_OF} as $${ERRORS_OF}`, `${IS_STALE} as $${IS_STALE}`, `${IS_REFRESHING} as $${IS_REFRESHING}`);
      optionTypes.push(
        'Pages as $Pages',
        'PreviousPages as $PreviousPages',
        'PagesOptions as $PagesOptions',
        'QueryErrorEntry as $QueryErrorEntry',
        'QueryOptions as $QueryOptions',
        'RefetchOptions as $RefetchOptions',
      );
    }
  }
  entries.push(`${CONNECT} as $${CONNECT}`);
  optionTypes.push('Client as $Client');
  if (mutationType) {
    if (hooks) entries.push(`${START_MUTATION} as $${START_MUTATION}`);
    optionTypes.push('MutationOptions as $MutationOptions', 'EntityRef as $EntityRef');
  }
  if (subscriptionType) {
    if (hooks) {
      entries.push(`${START_SUBSCRIPTION} as $${START_SUBSCRIPTION}`);
      optionTypes.push('SubscriptionOptions as $SubscriptionOptions');
    }
    optionTypes.push('StreamOptions as $StreamOptions');
  }
  // With operation directives in the config, the options of a call take their values for that call
  // (`directives`), typed below from `$Directives`: the runtime's are imported as `$<Name>Of`.
  const directed = Object.keys(options.operationDirectives ?? {}).length > 0;
  const ownOptions = (entry: string) => (directed && OWN_OPTIONS.some((name) => entry === `${name} as $${name}`) ? `${entry}Of` : entry);
  // Definitions and `connect` are the framework-free core's, whichever view library the hooks
  // are bound to: compiled modules import them from there (see `ModuleAnalysis.importEdits`).
  // With `signals`, `connect` is the signals entry's, which wraps the core one and adds `live`.
  const signals = !!options.signals && !!model.queryType;
  const core = hooks && options.runtime.startsWith(`${CORE_RUNTIME}/`);
  const own = (entry: string) => core && (entry.startsWith(`${DEFINE_QUERY} `) || entry.startsWith(`${DEFINE_PAGES} `) || (!signals && entry.startsWith(`${CONNECT} `)));
  const live = (entry: string) => signals && entry.startsWith(`${CONNECT} `);
  if (core) out += `import { ${entries.filter(own).join(', ')} } from ${JSON.stringify(CORE_RUNTIME)};\n`;
  if (signals) {
    // Without a view library, `refetch`, `errorsOf`, `isStale` and `isRefreshing` of live queries come from the signals entry too.
    const extra = hooks ? [] : [`${REFETCH} as $${REFETCH}`, `${ERRORS_OF} as $${ERRORS_OF}`, `${IS_STALE} as $${IS_STALE}`, `${IS_REFRESHING} as $${IS_REFRESHING}`];
    out += `import { ${[...entries.filter(live), ...extra].join(', ')} } from ${JSON.stringify(SIGNALS_RUNTIME)};\n`;
    out += `import type { Live as $Live, LiveFeed as $LiveFeed, LiveOptions as $LiveOptions${directed ? 'Of' : ''}, LivePreviousFeed as $LivePreviousFeed, ReadonlySignal as $ReadonlySignal } from ${JSON.stringify(SIGNALS_RUNTIME)};\n`;
    if (!hooks) optionTypes.push('QueryErrorEntry as $QueryErrorEntry', 'RefetchOptions as $RefetchOptions');
  }
  out += `import { ${entries.filter((entry) => !own(entry) && !live(entry)).join(', ')} } from ${runtime};\n`;
  out += `import type { ${optionTypes.map(ownOptions).join(', ')} } from ${runtime};\n`;
  // The view-only exports: a module for the framework-free runtime has no components or hooks.
  if (hooks && model.queryType) {
    out += '\n/** Suspense and an error boundary in one: `<QueryBoundary pending={...} fallback={(error, retry) => ...}>`. */\n';
    out += `export { ${QUERY_BOUNDARY} } from ${runtime};\n`;
    // Without `@defer` in the schema, `<Later>` is the compiler's error (it names `later: 'defer'`), and the
    // runtime need not have it: the name is a `QueryBoundary`, so the app's code types as written.
    const later = model.canDefer ? LATER : QUERY_BOUNDARY;
    out += `import { ${later} as $${later} } from ${runtime};\n`;
    out += '\n/**\n';
    out += ' * A `QueryBoundary` whose children\'s data may arrive after the rest of the response (`@defer`):\n';
    out += ' * `<Later pending={...} fallback={(error, retry) => ...}><Comments todo={todo} /></Later>`.\n';
    out += ' */\n';
    out += `export const ${LATER}: typeof $${later} = $${later};\n`;
  }
  if (model.schema.getMutationType()) {
    out += '\n/** A key for an object that is being created, for `insert: { into, value: { id: temporaryId(), ... } }`. */\n';
    out += `export { temporaryId } from ${runtime};\n`;
  }
  if (hooks) {
    out += '\n/**\n';
    out += ' * Runs an async function (a mutation, say) and tracks it: `const [run, pending, error] = useAction(fn)`.\n';
    out += ' * `run` resolves to what `fn` returned, or `undefined` when it failed; it never rejects.\n';
    out += ' */\n';
    out += `export const ${USE_ACTION}: typeof $${USE_ACTION} = $${USE_ACTION};\n`;
  }
  out += '\n';

  const types = Object.values(model.schema.getTypeMap())
    .filter((type) => !type.name.startsWith('__'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const type of types) {
    if (isScalarType(type)) {
      // A custom scalar the config gives a type has a name of its own, for values passed
      // around on their own (`const at: DateTime = order.placedAt`); fields spell the type out.
      // Not when that type names the scalar (`Date: 'Date'` would be an alias of itself).
      const mapped = options.scalars && Object.hasOwn(options.scalars, type.name) && !(type.name in BUILTIN_SCALARS) ? options.scalars[type.name]! : undefined;
      if (mapped !== undefined && !new RegExp(`(^|[^\\w$.])${type.name}($|[^\\w$])`).test(mapped)) {
        out += doc(type.description, undefined, '');
        out += `export type ${type.name} = ${mapped};\n\n`;
      }
      continue;
    }
    out += doc(type.description, undefined, '');
    // Object and input types are aliases of object types, not interfaces: TypeScript lets an alias stand for an index
    // signature (`Record<string, unknown>`), which an interface never does. What a function typed so reads of the data
    // the compiler says itself (TACTIQL1352).
    if (isObjectType(type)) {
      out += `export type ${type.name} = {\n  readonly __typename: '${type.name}';\n`;
      for (const def of Object.values(type.getFields())) out += field(def);
      out += '};\n\n';
    } else if (isInterfaceType(type) || isUnionType(type)) {
      const members = model.possibleTypes(type.name);
      out += `export type ${type.name} = ${members.length ? members.join(' | ') : 'never'};\n\n`;
    } else if (isEnumType(type)) {
      const values = type.getValues().map((value) => `'${value.name}'`);
      out += `export type ${type.name} = ${values.length ? values.join(' | ') : 'never'};\n\n`;
    } else if (isInputObjectType(type)) {
      out += `export type ${type.name} = {\n`;
      for (const def of Object.values(type.getFields())) {
        out += doc(def.description, def.deprecationReason, '  ');
        out += `  readonly ${def.name}${isOptionalInput(def) ? '?' : ''}: ${input(def.type)};\n`;
      }
      out += '};\n\n';
    }
  }

  if (optionalFields) {
    out += '/** A field whose arguments are all optional: read it as is (no arguments), or call it with them. */\n';
    out += 'type $Field<T, Args> = T & ((args?: Args) => T);\n\n';
  }

  if (model.queryType) {
    const query = model.queryType;
    // Schema types keep their names; the runtime's types are then only reachable with `$`.
    const free = (name: string) => !model.schema.getType(name);
    out += '/** The argument list of a definition after the query root: none, one, or one with a default. */\n';
    out += 'type $Params = [] | [arg: unknown] | [arg?: unknown];\n';
    out += 'type $ParamsOf<F> = F extends (query: never, ...args: infer P) => unknown ? P : never;\n';
    out += 'type $Rest<P extends $Params, O> = P extends [] ? [options?: O] : [] extends P ? [arg?: P[0], options?: O] : [arg: P[0], options?: O];\n';
    out += 'type $Listen<P extends $Params, L> = P extends [] ? [listener: L] : [arg: P[0], listener: L];\n';
    if (signals) {
      out += 'type $LiveArg<A> = A | $ReadonlySignal<A>;\n';
      out += 'type $LiveRest<P extends $Params> = P extends [] ? [options?: $LiveOptions] : [] extends P ? ' +
        '[arg?: $LiveArg<P[0]>, options?: $LiveOptions] : [arg: $LiveArg<P[0]>, options?: $LiveOptions];\n';
    }
    out += '\n/**\n';
    out += ' * A query defined outside components with `defineQuery()`: `R` is what its callback\n';
    out += ' * returns, `P` the argument it takes. Run it with ' +
      (hooks ? '`startQuery(definition, arg)` or\n * `connect(client)`' : '`connect(client)`') + '; every reader of its result adds to the one operation.\n';
    out += ' */\n';
    out += `export interface ${QUERY_DEFINITION}<R, P extends $Params = []> {\n  readonly $result?: R;\n  readonly $params?: P;\n}\n`;
    if (free('QueryDefinition')) out += `export type QueryDefinition<R, P extends $Params = []> = ${QUERY_DEFINITION}<R, P>;\n`;
    out += '\n/**\n';
    out += ' * Where a query is written (' + (hooks ? '`startQuery({ stableUnder })`, ' : '') + "`defineQuery(fn, { stableUnder })`): the fields of its\n";
    out += " * list's items its filter and order do not depend on, `['done']`. After a mutation that changes only these (or what\n";
    out += ' * the list shows with the same value) of items the list holds, the query is patched and not asked again. Without it,\n';
    out += ' * the query is asked again after a mutation that returns one of its items: one request too many, never a stale list.\n';
    out += ' * Written as an array of strings in the call: the compiler carries it to every reader of the query.\n';
    out += ' */\n';
    out += 'export interface $ListOptions {\n  stableUnder?: readonly string[];\n}\n';
    out += '\n/**\n';
    out += ' * Defines a query at module level: `export const issue = defineQuery((query, number: number) => query.issue({ number }))`.\n';
    out += ' * The callback is the body of one operation; its argument (at most one, a value or an\n';
    out += ' * object) becomes its variables. Write it inline, reading only the query, the argument\n';
    out += ' * and module constants. Its options, `{ stableUnder }`, say what its list does not depend on.\n';
    out += ' */\n';
    out += `export const ${DEFINE_QUERY}: <F extends (query: ${query}, arg: never) => unknown>(callback: F, options?: $ListOptions) => ${QUERY_DEFINITION}<ReturnType<F>, $ParamsOf<F>> = $${DEFINE_QUERY} as never;\n`;
    // The page function is inferred whole, so its parameter gets its type from its
    // annotation or default (`offset = 0`); a type parameter for it would be `unknown`.
    out += '\n/** The page parameter of a page function, with its default applied. */\n';
    out += 'type $PageParam<F> = F extends (query: never, param: infer P, ...rest: never[]) => unknown ? Exclude<P, undefined> : undefined;\n';
    out += '/** The argument list of a feed definition after the query root and the page parameter. */\n';
    out += 'type $FeedParamsOf<F> = F extends (query: never, param: never, ...args: infer P) => unknown ? P : never;\n';
    out += '/** The second function of a feed (`definePages(page, next)`): the parameter of the page after (or before) a page. */\n';
    out += 'type $Then<F extends (...args: any) => unknown> = (page: ReturnType<F>, param: $PageParam<F>) => $PageParam<F> | null | undefined;\n';
    // One signature for both directions (not an overload each): a function that returns the wrong type is then
    // reported where it is, `next` or `previous`, rather than by the last overload, which names the other direction.
    out += '/** What follows the page function: `next` (a function, or `{ next }`), or `{ previous }` for a list read from its end. */\n';
    out += 'type $Paging<F extends (...args: any) => unknown> = $Then<F> | { next: $Then<F> } | { previous: $Then<F> };\n';
    out += '/** `Next` for a feed that pages forward, `Previous` for one given `{ previous }`. */\n';
    out += 'type $ByDirection<T, Next, Previous> = T extends { previous: unknown } ? Previous : Next;\n';
    out += '\n/**\n';
    out += ' * A list defined outside components with `definePages()`, read page by page: `R` is what its page\n';
    out += ' * function returns for one page, `P` the argument it takes after the page parameter. Read it with\n';
    out += (hooks ? ' * `startPages(definition, arg)`, or with `connect(client)`' : ' * `connect(client)`') + ': `api.pages()`, `api.preload()`' + (signals ? ', `api.live()`' : '') + '.\n';
    out += ' */\n';
    // Required, so that a definition of one result is not one of these (both have optional members only otherwise).
    out += `export interface ${PAGES_DEFINITION}<R, P extends $Params = []> {\n  readonly $pages: true;\n  readonly $page?: R;\n  readonly $params?: P;\n}\n`;
    if (free('PagesDefinition')) out += `export type PagesDefinition<R, P extends $Params = []> = ${PAGES_DEFINITION}<R, P>;\n`;
    out += '/** A list defined with `definePages(page, { previous })`: it opens at its end, and `loadPrevious()` reads the page before. */\n';
    out += `export interface ${PREVIOUS_PAGES_DEFINITION}<R, P extends $Params = []> extends ${PAGES_DEFINITION}<R, P> {\n  readonly $previous: true;\n}\n`;
    out += '\n/**\n';
    out += ' * Defines a list read page by page, at module level' + (hooks ? ': the same two functions as `startPages()`.\n' : '.\n');
    out += " * `page` reads one page from the query, given the page parameter (the first page gets its default)\n";
    out += ' * and at most one argument after it; `next` returns the parameter of the page after a page, or\n';
    out += ' * `null` or `undefined` when there is none. Write both inline, reading only the query, the\n';
    out += ' * parameters and module constants. `{ previous }` in its place reads the list from its end: it\n';
    out += ' * returns the parameter of the page before a page.\n';
    out += ' */\n';
    out += `export const ${DEFINE_PAGES}: {\n` +
      `  <F extends (query: ${query}, param: never, arg: never) => unknown, T extends $Paging<F>>(page: F, next: T): ` +
      `$ByDirection<T, ${PAGES_DEFINITION}<ReturnType<F>, $FeedParamsOf<F>>, ${PREVIOUS_PAGES_DEFINITION}<ReturnType<F>, $FeedParamsOf<F>>>;\n` +
      `} = $${DEFINE_PAGES} as never;\n`;
    if (hooks) {
      out += '\n/**\n';
      out += ' * Starts a query. Read fields off the returned object like plain data: the tactiql\n';
      out += ' * compiler follows what you read and builds the GraphQL operation from it. Given a\n';
      out += ' * definition and its argument, runs the definition and returns what its callback returns.\n';
      out += ' * Given an object of the schema (`startQuery(todo)`), reads it again by its key in a request\n';
      out += ' * of its own, sent when the component mounts: what is read from the result is asked there.\n';
      out += ' */\n';
      out += `export const ${START_QUERY}: {\n  (options?: $QueryOptions & $ListOptions): ${query};\n  <R, P extends $Params>(definition: ${QUERY_DEFINITION}<R, P>, ...rest: $Rest<P, $QueryOptions>): R;\n` +
        `  <T extends { readonly __typename: string }>(object: T, options?: $QueryOptions): T;\n} = $startQuery as never;\n`;
      // A schema type called `Pages` keeps its name; the runtime's type is then only `$Pages`.
      const pages = free('Pages') ? 'Pages' : '$Pages';
      if (pages === 'Pages') {
        out += '\n/** What `startPages()` returns: the pages loaded so far, and how to load the next one. */\n';
        out += 'export type Pages<T> = $Pages<T>;\n';
      }
      out += '\n/**\n';
      out += ' * Reads one list page by page. `page` reads one page from its query, given the page\n';
      out += " * parameter (the first page gets the parameter's default); `next` returns the parameter\n";
      out += ' * of the page after a page, or `null` or `undefined` when there is none. Write both inline.\n';
      out += ' * Given schema data first (`startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next)`),\n';
      out += " * the first page comes with the query that data comes from, and later pages are read through the entity's\n";
      out += ' * key: `node(id:)`, the config\'s `refetch` field for its type, or `refetchFrom`. Given a definition of\n';
      out += ' * `definePages()` and its argument, reads that list.\n';
      out += ' */\n';
      // `{ previous }` reads the list from its end: `PreviousPages`, with `hasPrevious` and `loadPrevious()` (no `loadMore()`).
      const nested = `$PagesOptions & { refetchFrom?: (query: ${query}) => S | null | undefined }`;
      out += `export const ${START_PAGES}: {\n` +
        `  <R, P extends $Params>(definition: ${PREVIOUS_PAGES_DEFINITION}<R, P>, ...rest: $Rest<P, $PagesOptions>): $PreviousPages<R>;\n` +
        `  <R, P extends $Params>(definition: ${PAGES_DEFINITION}<R, P>, ...rest: $Rest<P, $PagesOptions>): ${pages}<R>;\n` +
        `  <F extends (query: ${query}) => unknown, T extends $Paging<F>>(page: F, next: T, options?: $PagesOptions): ` +
        `$ByDirection<T, ${pages}<ReturnType<F>>, $PreviousPages<ReturnType<F>>>;\n` +
        `  <S extends object, F extends (source: S) => unknown, T extends $Paging<F>>(source: S, page: F, next: T, options?: ${nested}): ` +
        `$ByDirection<T, ${pages}<ReturnType<F>>, $PreviousPages<ReturnType<F>>>;\n` +
        `} = $${START_PAGES} as never;\n`;
      out += '\n/**\n';
      out += ' * Runs what `startQuery()` or `startPages()` returned again, keeping the data on screen\n';
      out += ' * until the fresh data is in. Call it from an event handler or an effect.\n';
      out += ' */\n';
      out += `export const ${REFETCH}: (target: unknown, options?: $RefetchOptions) => globalThis.Promise<void> = $${REFETCH} as never;\n`;
      out += '\n/**\n';
      out += ' * The GraphQL errors of the result the data of a query (or the pages of a feed) came from, by field\n';
      out += ' * names. Only for a query started with `{ partial: true }`: without it, a result with errors throws.\n';
      out += ' */\n';
      out += `export const ${ERRORS_OF}: (target: unknown) => readonly $QueryErrorEntry[] = $${ERRORS_OF} as never;\n`;
      out += '\n/** Whether a query started with `{ keepPrevious: true }` shows the data of earlier arguments while new data loads. */\n';
      out += `export const ${IS_STALE}: (target: unknown) => boolean = $${IS_STALE} as never;\n`;
      out += '\n/**\n';
      out += ' * Whether the network is being asked again for the arguments a query (or feed) shows, from the request\n';
      out += ' * going out until its answer is in: after a mutation, `refetch()`, `cache-and-network`. Not for a poll,\n';
      out += ' * a first load, `loadMore()`, nor while `isStale` shows data of earlier arguments.\n';
      out += ' */\n';
      out += `export const ${IS_REFRESHING}: (target: unknown) => boolean = $${IS_REFRESHING} as never;\n`;
    }
    if (signals && !hooks) {
      out += '\n/** Asks the network again for what `api.live()` returned (or its data). Call it from an event handler or an effect. */\n';
      out += `export const ${REFETCH}: (target: object, options?: $RefetchOptions) => globalThis.Promise<void> = $${REFETCH} as never;\n`;
      out += "\n/** The GraphQL errors of the result a live query's data came from; only with `{ partial: true }`. */\n";
      out += `export const ${ERRORS_OF}: (target: object) => readonly $QueryErrorEntry[] = $${ERRORS_OF} as never;\n`;
      out += '\n/** Whether a live query started with `{ keepPrevious: true }` shows the data of an earlier argument. */\n';
      out += `export const ${IS_STALE}: (target: object) => boolean = $${IS_STALE} as never;\n`;
      out += '\n/** Whether the network is being asked again for the data a live query shows (not by a poll): `loading` with data shown. */\n';
      out += `export const ${IS_REFRESHING}: (target: object) => boolean = $${IS_REFRESHING} as never;\n`;
    }
    out += '\n/** Runs definitions, ad-hoc queries, mutations and subscriptions on a urql client: `connect(client)`. */\n';
    out += `export interface ${API} {\n`;
    out += '  readonly client: $Client;\n';
    out += '  /**\n';
    out += '   * Starts the definition\'s request unless the cache has it. Resolves when the result is\n';
    out += '   * cached; rejects only when `signal` aborts. Call it from a loader or an event handler,\n';
    out += '   * not while rendering.\n';
    out += '   */\n';
    out += `  preload<R, P extends $Params>(definition: ${QUERY_DEFINITION}<R, P> | ${PAGES_DEFINITION}<R, P>, ...rest: $Rest<P, Pick<$FetchOptions, 'signal'${directed ? " | 'directives'" : ''}>>): globalThis.Promise<void>;\n`;
    out += '  /** Runs the definition (`network-only` unless `requestPolicy` says otherwise); rejects with `CombinedError` on any error, and with `signal`\'s reason when it aborts. */\n';
    out += `  fetch<R, P extends $Params>(definition: ${QUERY_DEFINITION}<R, P>, ...rest: $Rest<P, $FetchOptions>): globalThis.Promise<R>;\n`;
    out += '  /** An operation of its own, written inline: values it captures are variables, evaluated at the call. */\n';
    out += `  query<R>(callback: (query: ${query}) => R, options?: $FetchOptions): globalThis.Promise<R>;\n`;
    out += '  /**\n';
    out += "   * The pages of a feed definition, one request each (`network-only` unless `requestPolicy` says otherwise), as\n";
    out += '   * `for await (const page of api.pages(definition, arg))` reads them. Stops after the last page or when the loop is\n';
    out += '   * left; a failed page rejects with `CombinedError`, and `signal` aborting with its reason.\n';
    out += '   */\n';
    out += `  pages<R, P extends $Params>(definition: ${PAGES_DEFINITION}<R, P>, ...rest: $Rest<P, $FetchOptions>): globalThis.AsyncIterable<R>;\n`;
    out += '  /** Calls the listener with `{ data, loading, error }` as the definition\'s result changes; returns what stops it. */\n';
    out += `  watch<R, P extends $Params>(definition: ${QUERY_DEFINITION}<R, P>, ...rest: $Listen<P, (state: $WatchState<R>) => void>): $Watching<P extends [] ? undefined : P[0]>;\n`;
    if (signals) {
      out += '  /**\n';
      out += "   * The definition's result as signals, `{ data, loading, error }`: nothing is requested until one has a\n";
      out += '   * subscriber. The argument is a value or a signal (`computed(() => ...)`); a new value runs it again.\n';
      out += '   * A feed definition\'s pages are `{ pages, hasMore, loading, error }`, with `loadMore()`: a new argument starts at page one.\n';
      out += '   */\n';
      out += `  ${LIVE}<R, P extends $Params>(definition: ${PREVIOUS_PAGES_DEFINITION}<R, P>, ...rest: $LiveRest<P>): $LivePreviousFeed<R>;\n`;
      out += `  ${LIVE}<R, P extends $Params>(definition: ${PAGES_DEFINITION}<R, P>, ...rest: $LiveRest<P>): $LiveFeed<R>;\n`;
      out += `  ${LIVE}<R, P extends $Params>(definition: ${QUERY_DEFINITION}<R, P>, ...rest: $LiveRest<P>): $Live<R>;\n`;
    }
    out += '  /** Applies a mutation result this client did not send (a server action returned it) to what is on screen. */\n';
    out += `  accept(result: unknown, options?: { refetch?: readonly ${mutationType || subscriptionType ? '$Typename' : 'string'}[]; keyFields?: readonly string[]; keys?: Readonly<Record<string, readonly string[] | null>> }): void;\n`;
    if (mutationType) out += `  readonly mutation: ${MUTATION_EXECUTOR};\n`;
    if (subscriptionType) out += `  readonly subscription: ${SUBSCRIPTION_STREAM};\n`;
    // The config's operation directives: the values of the arguments it names, per directive.
    const directives = operationDirectivesOf(model, options.operationDirectives ?? {});
    if (directives.length) {
      out += "  /** In the types only, never set: the values of the config's operation directives. `<Hydrate api={api}>` requires them\n";
      out += "   * (`directives={{ ... }}`, what the browser's client sends; `directives={false}`: none). */\n";
      out += "  readonly '~directives'?: $Directives;\n";
      out += "  /** The values of the config's operation directives the client sends from now on, in place of all it had: every query,\n";
      out += '   * feed, live query and watch on screen asks again with them (`directives` in the request log). */\n';
      out += '  setDirectives(values: $Directives): void;\n';
    }
    out += '}\n';
    if (free('Api')) out += `export type Api = ${API};\n`;
    let directivesOption = '';
    if (directives.length) {
      const argumentsOf = (directive: (typeof directives)[number]) => model.schema.getDirective(directive.directive)!.args
        .filter((arg) => directive.arguments.some((each) => each.name === arg.name));
      const entry = (directive: (typeof directives)[number]) => {
        const list = argumentsOf(directive);
        return { required: !list.every(isOptionalInput), text: `{ ${list.map((arg) => `readonly ${arg.name}${isOptionalInput(arg) ? '?' : ''}: ${input(arg.type)}`).join('; ')} }` };
      };
      const entries = directives.map((directive) => ({ directive, ...entry(directive) }));
      out += '\n/**\n * The values of the config\'s operation directives, written on every operation of the kinds each is\n';
      out += ' * declared for (`@inContext(country: $inContext_country)`): `connect({ ..., directives })`.\n */\n';
      out += `export interface $Directives {\n${entries.map(({ directive, required, text }) => `  readonly ${directive.directive}${required ? '' : '?'}: ${text};\n`).join('')}}\n`;
      if (free('Directives')) out += 'export type Directives = $Directives;\n';
      // One call's values (its `directives` option): any argument, in place of the api's.
      out += '\n/** The values of the config\'s operation directives for one call (its `directives` option): each argument given is sent in place of the api\'s. */\n';
      out += 'export type $DirectivesFor = { readonly [D in keyof $Directives]?: { readonly [A in keyof NonNullable<$Directives[D]>]?: NonNullable<$Directives[D]>[A] } };\n';
      out += 'type $WithDirectives<O> = Omit<O, \'directives\'> & { readonly directives?: $DirectivesFor };\n';
      for (const name of OWN_OPTIONS) {
        const imported = name === 'LiveOptions' ? signals : optionTypes.includes(`${name} as $${name}`);
        if (!imported) continue;
        const [declared, passed] = OWN_PARAMETERS[name];
        out += `type $${name}${declared} = $WithDirectives<$${name}Of${passed}>;\n`;
      }
      directivesOption = ` & { directives${entries.some((each) => each.required) ? '' : '?'}: $Directives }`;
    }
    const connectOptions = `(typeof $${CONNECT} extends (client: infer O) => unknown ? Exclude<O, $Client${signals ? ' | $ReadonlySignal<$Client | null>' : ''}>${directivesOption} : never)`;
    // A client the app made itself (a urql Provider's) is given the values with it.
    const ownClient = directivesOption ? `  (client: $Client, options: { directives: $Directives }): ${API};\n` : '';
    if (signals) {
      out += '\n/**\n * What `connect(signal)` returns: the api of the client the signal holds now (`null`: signed out). Live\n';
      out += ' * queries and `watch` follow it; the other calls use the client current when called, and reject without one.\n */\n';
      out += `export interface ${SESSION_API} extends Omit<${API}, 'client'> {\n  readonly client: $Client | null;\n}\n`;
      if (free('SessionApi')) out += `export type SessionApi = ${SESSION_API};\n`;
      out += '\n/**\n * Binds definitions and operations to a urql client; the same client gives the same object.\n';
      out += ' * Given options (`connect({ url })`), it makes the client: one `<Hydrate>` can send what it fetched from.\n';
      out += ' * Given a signal of the client (`computed(() => token.value ? makeClient(token.value) : null)`), it follows\n';
      out += ' * it: sign-in, sign-out, another account. Pass the signal itself, not its value, at module level.\n */\n';
      out += `export const ${CONNECT}: {\n  (client: $ReadonlySignal<$Client | null>): ${SESSION_API};\n${ownClient}  (client: $Client | ${connectOptions}): ${API};\n} = $${CONNECT} as never;\n`;
    } else {
      out += '\n/**\n * Binds definitions and operations to a urql client; the same client gives the same object.\n';
      out += ' * Given options (`connect({ url })`), it makes the client: one `<Hydrate>` can send what it fetched from.\n';
      if (ownClient) out += ' * A client you made yourself sends the values of the operation directives given with it: `connect(client, { directives })`.\n';
      out += ' */\n';
      out += ownClient
        ? `export const ${CONNECT}: {\n${ownClient}  (client: $Client | ${connectOptions}): ${API};\n} = $${CONNECT} as never;\n`
        : `export const ${CONNECT}: (client: $Client | ${connectOptions}) => ${API} = $${CONNECT} as never;\n`;
    }
  }

  if (mutationType || subscriptionType) {
    out += '\n/** The object types of the schema, as mutation and subscription options name them. */\n';
    out += `type $Typename = ${objectTypes.length ? objectTypes.map((name) => `'${name}'`).join(' | ') : 'never'};\n`;
  }
  if (mutationType) {
    // A literal names the object by its key fields (`{ __typename: 'Todo', id }`): a field the
    // type's key does not have is an error. Query data of any object type is an $EntityRef.
    const refs = objectTypes.flatMap((name) => {
      const type = model.schema.getType(name);
      const keys = identityFields(model, options.keyFields ?? [], name, options.keys);
      if (!isObjectType(type) || !keys.length) return [];
      const fields = type.getFields();
      return [`{ readonly __typename: '${name}'; ${keys.map((key) => `readonly ${key}: ${fields[key] ? output(fields[key].type) : 'unknown'}`).join('; ')} }`];
    });
    out += '\n/** What `remove` takes: query data, or an object\'s typename and key fields. */\n';
    out += `type $Ref = $EntityRef<$Typename>${refs.map((ref) => `\n  | ${ref}`).join('')};\n`;
  }

  if (mutationType) {
    out += `\n/** Runs mutations: \`await mutation.field(args)\`. What you read from the result is selected. */\n`;
    out += `export interface ${MUTATION_EXECUTOR} {\n`;
    for (const def of Object.values(mutationType.getFields())) out += mutationField(def);
    out += '}\n\n';
    if (typedPatches) {
      const patches = objectTypes.flatMap((name) => {
        const each = identityFields(model, options.keyFields ?? [], name, options.keys).length ? optimisticType(name) : undefined;
        return each ? [`(${each} & { readonly __typename: '${name}' })`] : [];
      });
      out += '/** What `optimistic` takes on a mutation that returns a scalar: objects that say their type. */\n';
      out += `type $OptimisticPatch = ${patches.length ? patches.join(' | ') : 'never'};\n`;
      // The root's own values (`{ __typename: 'Query', openCount: n }`): fields without
      // arguments whose values are not objects. An object a root field returns is patched by its type.
      const root = model.schema.getQueryType();
      const rootFields = root ? Object.values(root.getFields()).filter((def) => !def.args.length && !isCompositeType(getNamedType(def.type))) : [];
      const rootPatch = root && rootFields.length
        ? `{ readonly __typename: '${root.name}'; ${rootFields.map((def) => `readonly ${def.name}?: ${output(def.type)}`).join('; ')} }`
        : undefined;
      out += '/** What `patch` takes on any mutation: objects that say their type, and the root\'s own values. */\n';
      out += `type $Patch = ${rootPatch ? `$OptimisticPatch | ${rootPatch}` : '$OptimisticPatch'};\n`;
    }
    if (optimisticTypes) {
      out += '/** What `optimistic` takes per object: its key fields, and the fields to show while the mutation runs. */\n';
      out += `${optimisticTypes}\n`;
    }
    if (hooks) {
      out += '/**\n';
      out += ' * Returns the mutation executor. Call it while rendering and run mutations with it\n';
      out += ' * later, e.g. in an event handler; every call site is one GraphQL mutation.\n';
      out += ' */\n';
      out += `export const ${START_MUTATION}: () => ${MUTATION_EXECUTOR} = $${START_MUTATION} as never;\n`;
    }
  }

  if (subscriptionType) {
    if (hooks) {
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
    out += '\n/**\n';
    out += ' * Subscriptions of `connect(client)`: each call returns an async iterable of the events;\n';
    out += ' * breaking out of `for await` unsubscribes. Every call site is one GraphQL subscription.\n';
    out += ' */\n';
    out += `export interface ${SUBSCRIPTION_STREAM} {\n`;
    for (const def of Object.values(subscriptionType.getFields())) {
      const comment = doc(def.description, def.deprecationReason, '  ');
      out += `${comment}  ${def.name}(${executorParams(def, ['options?: $StreamOptions<$Typename>'])}): AsyncIterable<${output(def.type)}>;\n`;
    }
    out += '}\n';
  }

  return out;
}
