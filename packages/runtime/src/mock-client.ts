/**
 * `mockClient()`: a urql `Client` whose only exchange answers each operation by reading
 * its document over a fixture of the schema's roots, written with field names like any
 * `mock()`. It stands in for the server, so the response holds exactly what the document
 * selects: a field the fixture has and the operation does not select is not in the data,
 * and the development guard throws at a read of it as it would against a real server. A
 * test can never pass on data the real query would not fetch.
 *
 * Everything after the response is the real runtime: the cache (the document cache or
 * Graphcache in front, `exchanges`), optimistic values, `loadMore()`, `refetch()`,
 * `errorsOf()`, Suspense and error boundaries. A field function that throws is a GraphQL
 * error at its path, with the data nulled as a server would; one that returns a promise is
 * a request in flight; `mockClient.networkError()` thrown or rejected fails the request.
 *
 * Only tests import it (through the generated `graphql.testing.ts`, which binds it to the
 * schema): nothing of it is in a production build.
 */
import { cacheExchange, makeErrorResult, makeResult, type Client, type Exchange, type Operation, type OperationResult } from '@urql/core';
import { filter, make, mergeMap, pipe, share, takeUntil } from 'wonka';
import { createClient } from './hydration.ts';
import { mockClients } from './mock-mark.ts';
import type { DirectiveValues } from './directives.ts';
import type { PartAsked } from './parts.ts';

/** What `graphql.testing.ts` knows of the schema, from codegen. */
export interface SchemaTable {
  /** The root types' names. */
  readonly roots: { readonly query?: string; readonly mutation?: string; readonly subscription?: string };
  /** Each object type's fields, with their GraphQL types (`'[Todo!]!'`). */
  readonly types: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Each interface and union with its object types (as in `graphql.cache.ts`). */
  readonly possibleTypes: Readonly<Record<string, readonly string[]>>;
  /** The arguments a schema default reaches, by type and field: their types and defaults. Others pass as the document gives them. */
  readonly arguments?: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, InputSpec>>>>>>;
  /** The input object types a default reaches, with those of their fields: types and defaults. */
  readonly inputs?: Readonly<Record<string, Readonly<Record<string, InputSpec>>>>;
}

/** An argument or an input object's field: its GraphQL type and its default, when the schema gives one. */
export interface InputSpec {
  readonly type: string;
  readonly default?: unknown;
}

/**
 * A field of a mock client's fixture: its value, or a function of its arguments (also for
 * a field without arguments) that returns the value, a promise of it (a request in
 * flight), or throws (a GraphQL error at its path). A plain value answers any arguments.
 */
export type Answer<T> = [T] extends [(args: infer A) => infer R]
  ? Answered<R> | ((args: NonNullable<A>) => Answered<R> | PromiseLike<Answered<R>>)
  : Answered<T> | ((args: Record<string, never>) => Answered<T> | PromiseLike<Answered<T>>);

/** A value of a fixture: any part of a schema type, each field an `Answer`. */
export type Answered<T> = T extends string | number | boolean | bigint | symbol | null | undefined
  ? T
  : T extends readonly (infer E)[]
    ? readonly Answered<E>[]
    : T extends object
      ? { readonly [K in keyof T]?: K extends '__typename' ? T[K] : Answer<T[K]> }
      : T;

type AnyFunction = (...args: never[]) => unknown;
type FixtureObjects<T> = Exclude<NonNullable<T>, AnyFunction | readonly unknown[] | string | number | boolean | bigint | symbol>;
type FixtureElements<T> = NonNullable<T> extends infer U ? (U extends readonly (infer E)[] ? E : never) : never;
type FixtureKeys<T> = T extends unknown ? keyof T : never;
type FixtureAt<T, K> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
/** The member of a union an object names by its `__typename`; all of them when it names none. */
type FixtureMember<T, F> = F extends { readonly __typename: infer N } ? Extract<T, { readonly __typename?: N }> : T;
type FixtureName<T> = T extends unknown ? (T extends { readonly __typename?: infer N } ? NonNullable<N> & string : 'this object') : never;

/**
 * A fixture `F` as written, checked against the fixture type `T`: each value as `T` has it, and
 * a field `T` does not have is the message `"Todo has no field staus"`, which the type error
 * names. Generic inference keeps `F`'s literals (`status: 'OPEN'`) but checks no excess
 * fields: this does (`defineFixture` in `graphql.testing.ts`).
 */
export type ExactFixture<T, F> = F extends AnyFunction
  ? F
  : F extends readonly (infer E)[]
    ? readonly ExactFixture<FixtureElements<T>, E>[]
    : F extends object
      ? ExactObject<FixtureMember<FixtureObjects<T>, F>, F>
      : F;

type ExactObject<T, F> = { [K in keyof F]: K extends FixtureKeys<T> ? ExactFixture<FixtureAt<T, K>, F[K]> : `${FixtureName<T>} has no field ${K & string}` };

/** A subscription field: an async iterable of events (each one answered as a result), or a function of the arguments returning one. */
export type SubscriptionAnswer<T> = [T] extends [(args: infer A) => infer R]
  ? AsyncIterable<Answered<R>> | ((args: NonNullable<A>) => AsyncIterable<Answered<R>>)
  : AsyncIterable<Answered<T>> | ((args: Record<string, never>) => AsyncIterable<Answered<T>>);

/** The fixture of a mock client, by root. Typed by the generated `graphql.testing.ts`. */
export interface MockFixture<Q = unknown, M = unknown, S = unknown> {
  query?: Answered<Q>;
  mutation?: Answered<M>;
  subscription?: { readonly [K in keyof S]?: SubscriptionAnswer<S[K]> };
}

export interface MockClientOptions {
  /**
   * Exchanges in front of the fixture, in order: a cache (`cacheExchange` of `@urql/core`, the
   * default, or `normalizedCache()` of `@tactiql/runtime/graphcache` with the generated options),
   * or any other. `[]` for none.
   */
  exchanges?: readonly Exchange[];
  /** The client's `requestPolicy`, `cache-first` unless given. */
  requestPolicy?: Operation['context']['requestPolicy'];
  /** The session the client is (`connect({ session })`): a test of an account switch under `<Hydrate>`. */
  session?: string;
  /**
   * The values of the config's operation directives the client sends, as `connect({ directives })`
   * takes them: `{ inContext: { country: 'CA' } }`. None by default. The fixture's answer does not
   * depend on them; the request log shows them with each request's variables.
   */
  directives?: DirectiveValues;
  /**
   * `false`: a query's `@defer` parts come with the rest of its response, as from a server that
   * does not split. By default each part comes on its own once its fields settle (a fixture's
   * field may be a promise, or a function returning one), after the fields outside the parts.
   */
  defer?: boolean;
  /**
   * Called, once per message, with each answer the fixture cannot give: a field the operation
   * selects that it lacks, a value of the wrong shape. The request fails with the same error.
   * By default it is thrown as an unhandled rejection, which fails the test run at its first
   * use and names it, wherever the screen shows the failed request (a part's fallback, a retry).
   */
  onFixtureError?: (error: Error) => void;
}

const NETWORK = Symbol.for('tactiql.mockNetworkError');

/**
 * An error that fails the whole request as a network error does (`error.networkError`),
 * when a field function of the fixture throws it or rejects with it.
 */
export function networkError(message = 'Failed to fetch'): Error {
  return Object.assign(new Error(message), { [NETWORK]: true });
}

const isNetworkError = (error: unknown) => typeof error === 'object' && error !== null && (error as Record<symbol, unknown>)[NETWORK] === true;

/** A non-null position that came out null: its parent is null instead (GraphQL's null propagation). */
class Bubble {}

/** A mistake of the fixture or the test, not something a server would answer: the request fails with it. */
class FixtureError extends Error {}

// Minimal shapes of a GraphQL document: the runtime does not depend on `graphql`.
interface Node { readonly kind: string }
interface Name { readonly value: string }
interface ValueNode extends Node { readonly value?: string; readonly name?: Name; readonly values?: readonly ValueNode[]; readonly fields?: readonly { readonly name: Name; readonly value: ValueNode }[] }
interface Directive { readonly name: Name; readonly arguments?: readonly { readonly name: Name; readonly value: ValueNode }[] }
interface Selection extends Node {
  readonly name?: Name;
  readonly alias?: Name;
  readonly arguments?: readonly { readonly name: Name; readonly value: ValueNode }[];
  readonly directives?: readonly Directive[];
  readonly selectionSet?: { readonly selections: readonly Selection[] };
  readonly typeCondition?: { readonly name: Name };
}
interface Definition extends Node {
  readonly operation?: 'query' | 'mutation' | 'subscription';
  readonly name?: Name;
  readonly typeCondition?: { readonly name: Name };
  readonly selectionSet: { readonly selections: readonly Selection[] };
  readonly variableDefinitions?: readonly { readonly variable: { readonly name: Name }; readonly defaultValue?: ValueNode }[];
}

interface Run {
  readonly name: string;
  readonly variables: Record<string, unknown>;
  readonly fragments: ReadonlyMap<string, Definition>;
  readonly errors: { message: string; path: (string | number)[] }[];
  /** Where the `@defer` parts met go, to run after: none, and they run with the rest. */
  readonly parts?: Part[];
}

/** A `@defer` part met while running: its fields, on which object, where in the response. */
interface Part {
  label: string | undefined;
  selections: readonly Selection[];
  source: object;
  typename: string;
  path: (string | number)[];
  names: readonly string[];
}

/** The `@defer` of a spread, when it defers (its `if` is not false): with its label. */
function deferOf(node: Selection, variables: Record<string, unknown>): { label: string | undefined } | undefined {
  const directive = node.directives?.find((each) => each.name.value === 'defer');
  if (!directive) return undefined;
  const condition = directive.arguments?.find((argument) => argument.name.value === 'if');
  if (condition && valueOf(condition.value, variables) === false) return undefined;
  const label = directive.arguments?.find((argument) => argument.name.value === 'label');
  return { label: label ? String(valueOf(label.value, variables)) : undefined };
}

/** A part's value over the one there: objects field by field, lists item by item, anything else replaced. */
function mergeValue(before: unknown, value: unknown): unknown {
  if (Array.isArray(value)) return Array.isArray(before) ? value.map((item, index) => mergeValue(before[index], item)) : value;
  return before && value && typeof before === 'object' && typeof value === 'object' && !Array.isArray(before) ? mergeAt(before, [], value as Record<string, unknown>) : value;
}

/** `data` with `part` merged at `path`: new objects on the path only, as urql merges a part. */
function mergeAt(data: unknown, path: readonly (string | number)[], part: Record<string, unknown>): unknown {
  if (data === null || typeof data !== 'object') return data;
  if (!path.length) {
    const out: Record<string, unknown> = { ...(data as Record<string, unknown>) };
    for (const [key, value] of Object.entries(part)) out[key] = mergeValue(out[key], value);
    return out;
  }
  const [step, ...rest] = path;
  if (Array.isArray(data)) {
    const out = [...data];
    out[step as number] = mergeAt(out[step as number], rest, part);
    return out;
  }
  const out = { ...(data as Record<string, unknown>) };
  out[step as string] = mergeAt(out[step as string], rest, part);
  return out;
}

function valueOf(node: ValueNode, variables: Record<string, unknown>): unknown {
  switch (node.kind) {
    case 'Variable': return variables[node.name!.value];
    case 'IntValue': case 'FloatValue': return Number(node.value);
    case 'BooleanValue': return (node as unknown as { value: boolean }).value;
    case 'NullValue': return null;
    case 'ListValue': return node.values!.map((value) => valueOf(value, variables));
    case 'ObjectValue': return Object.fromEntries(node.fields!.map((field) => [field.name.value, valueOf(field.value, variables)]));
    default: return node.value; // strings and enums
  }
}

function included(node: Selection, variables: Record<string, unknown>): boolean {
  for (const directive of node.directives ?? []) {
    const condition = directive.arguments?.find((argument) => argument.name.value === 'if');
    if (!condition) continue;
    const value = valueOf(condition.value, variables);
    if (directive.name.value === 'include' && !value) return false;
    if (directive.name.value === 'skip' && value) return false;
  }
  return true;
}

const named = (type: string) => type.replace(/[[\]!]/g, '');

/** Executes documents over a fixture, as a server would execute them over its data. */
class Executor {
  private readonly table: SchemaTable;
  private readonly report: (error: FixtureError) => void;
  constructor(table: SchemaTable, report: (error: FixtureError) => void = () => {}) {
    this.table = table;
    this.report = report;
  }

  /** A mistake of the fixture: said at once (see `onFixtureError`), and the request fails with it. */
  private fail(message: string): FixtureError {
    const error = new FixtureError(message);
    this.report(error);
    return error;
  }

  private matches(condition: string | undefined, typename: string): boolean {
    return !condition || condition === typename || !!this.table.possibleTypes[condition]?.includes(typename);
  }

  /**
   * A field's arguments as a server gives them to its resolver: each one the document gives
   * (a variable that was not given counts as not given), the schema's default for the others,
   * input objects with their fields' defaults.
   */
  argumentsOf(run: Run, typename: string, node: Selection): Record<string, unknown> {
    const specs = this.table.arguments?.[typename]?.[node.name!.value] ?? {};
    const args: Record<string, unknown> = {};
    for (const argument of node.arguments ?? []) {
      const value = valueOf(argument.value, run.variables);
      if (value !== undefined) args[argument.name.value] = value;
    }
    for (const [name, spec] of Object.entries(specs)) {
      const value = name in args ? args[name] : spec.default;
      if (value !== undefined) args[name] = this.coerce(spec.type, value);
    }
    return args;
  }

  private coerce(type: string, value: unknown): unknown {
    if (value === null || value === undefined) return value;
    if (type.endsWith('!')) return this.coerce(type.slice(0, -1), value);
    if (type.startsWith('[')) {
      const item = type.slice(1, -1);
      return Array.isArray(value) ? value.map((entry) => this.coerce(item, entry)) : [this.coerce(item, value)];
    }
    const fields = this.table.inputs?.[type];
    if (!fields || typeof value !== 'object' || Array.isArray(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(value)) if (entry !== undefined) out[name] = entry;
    for (const [name, spec] of Object.entries(fields)) {
      const entry = name in out ? out[name] : spec.default;
      if (entry !== undefined) out[name] = this.coerce(spec.type, entry);
    }
    return out;
  }

  /** The fields of a selection set for an object of a type, merged by response key (GraphQL's field collection). */
  private collect(run: Run, selections: readonly Selection[], typename: string, out: Map<string, Selection[]>, seen: Set<string>, deferred?: (selections: readonly Selection[], label: string | undefined) => void): void {
    for (const node of selections) {
      if (!included(node, run.variables)) continue;
      const defer = node.kind !== 'Field' && deferred ? deferOf(node, run.variables) : undefined;
      if (defer) {
        // A part: run after the rest (see `Run.parts`), on the same object.
        const fragment = node.kind === 'FragmentSpread' ? run.fragments.get(node.name!.value) : node;
        if (fragment && this.matches(fragment.typeCondition?.name.value, typename)) deferred!(fragment.selectionSet!.selections, defer.label);
        continue;
      }
      if (node.kind === 'Field') {
        const key = node.alias?.value ?? node.name!.value;
        const list = out.get(key);
        if (list) list.push(node);
        else out.set(key, [node]);
      } else if (node.kind === 'InlineFragment') {
        if (this.matches(node.typeCondition?.name.value, typename)) this.collect(run, node.selectionSet!.selections, typename, out, seen, deferred);
      } else if (node.kind === 'FragmentSpread') {
        const name = node.name!.value;
        const fragment = run.fragments.get(name);
        if (!fragment || seen.has(name) || !this.matches(fragment.typeCondition?.name.value, typename)) continue;
        seen.add(name);
        this.collect(run, fragment.selectionSet.selections, typename, out, seen, deferred);
      }
    }
  }

  /** `path` is the response's (response keys and indexes, as errors carry it); `names` the fields', as messages say it. */
  async object(run: Run, selections: readonly Selection[], source: object, typename: string, path: (string | number)[], names: readonly string[] = []): Promise<Record<string, unknown>> {
    const fields = new Map<string, Selection[]>();
    const parts = run.parts;
    this.collect(run, selections, typename, fields, new Set(), parts && ((deferred, label) => parts.push({ label, selections: deferred, source, typename, path, names })));
    const out: Record<string, unknown> = {};
    // Fields run in turn, as a server runs a mutation's: a fixture's functions may count calls.
    for (const [key, nodes] of fields) out[key] = await this.field(run, typename, source, nodes, [...path, key], [...names, nodes[0]!.name!.value]);
    return out;
  }

  private async field(run: Run, typename: string, source: object, nodes: Selection[], path: (string | number)[], names: readonly string[]): Promise<unknown> {
    const name = nodes[0]!.name!.value;
    if (name === '__typename') return typename;
    const type = this.table.types[typename]?.[name];
    if (type === undefined) throw this.fail(`tactiql: ${run.name} selects ${typename}.${name}, which the schema does not have: regenerate graphql.testing.ts (npx --no -- tactiql codegen).`);
    if (!(name in source)) {
      // Where, by field names and list positions: `thread.related[0].author`.
      const where = shownPath(path, names);
      throw this.fail(
        `tactiql: the fixture for ${run.name} has no \`${where}\` (${typename}.${name}), which the operation selects. ` +
          `Add ${name} to the ${typename} at ${shownPath(path.slice(0, -1), names.slice(0, -1)) || 'the root'}, or run ` +
          '`npx --no -- tactiql print --fixture <Screen>`, which prints a fixture with every field the screen\'s queries select.',
      );
    }
    const args = this.argumentsOf(run, typename, nodes[0]!);
    let value: unknown = (source as Record<string, unknown>)[name];
    try {
      if (typeof value === 'function') value = (value as (args: unknown) => unknown).call(source, args);
      value = await value;
    } catch (error) {
      if (isNetworkError(error) || error instanceof FixtureError) throw error;
      run.errors.push({ message: error instanceof Error ? error.message : String(error), path });
      // The thrown error is the field's one error: a non-null field passes the null up, as a server does.
      if (type.endsWith('!')) throw new Bubble();
      return null;
    }
    return this.complete(run, type, nodes, value, path, names);
  }

  async complete(run: Run, type: string, nodes: Selection[], value: unknown, path: (string | number)[], names: readonly string[]): Promise<unknown> {
    const at = names.join('.');
    if (type.endsWith('!')) {
      // A null the fixture gave is an error at its field, as a server's is; a null from a
      // field below already has its error.
      if (value === null || value === undefined) {
        run.errors.push({ message: `Cannot return null for non-null field ${at} (${type}): the fixture has ${value === null ? 'null' : 'nothing'} there.`, path });
        throw new Bubble();
      }
      const result = await this.complete(run, type.slice(0, -1), nodes, value, path, names);
      if (result === null) throw new Bubble();
      return result;
    }
    if (value === null || value === undefined) return null;
    if (type.startsWith('[')) {
      if (!Array.isArray(value)) {
        throw this.fail(`tactiql: ${run.name} reads a list at ${at}, and the fixture has ${describe(value)} there: give it a list.`);
      }
      const item = type.slice(1, -1);
      try {
        const out: unknown[] = [];
        for (const [index, entry] of value.entries()) out.push(await this.complete(run, item, nodes, entry, [...path, index], names));
        return out;
      } catch (error) {
        if (error instanceof Bubble) return null;
        throw error;
      }
    }
    const declared = named(type);
    const composite = !!this.table.types[declared] || !!this.table.possibleTypes[declared];
    if (!composite) return value; // a scalar or an enum, custom scalars included: a leaf as it is given
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw this.fail(`tactiql: ${run.name} reads a ${declared} at ${at}, and the fixture has ${describe(value)} there: give it an object.`);
    }
    const typename = this.typenameOf(run, declared, value, at);
    const selections = nodes.flatMap((node) => node.selectionSet?.selections ?? []);
    try {
      return await this.object(run, selections, value, typename, path, names);
    } catch (error) {
      if (error instanceof Bubble) return null;
      throw error;
    }
  }

  /** The object type of a fixture's object: its `__typename`, or the declared type when it can be only one. */
  private typenameOf(run: Run, declared: string, value: object, at: string): string {
    const given = (value as { __typename?: unknown }).__typename;
    const candidates = this.table.possibleTypes[declared] ?? [declared];
    if (typeof given === 'string') {
      if (!candidates.includes(given)) {
        throw this.fail(`tactiql: the fixture's object at ${at} in ${run.name} says __typename: '${given}', but a ${declared} is one of ${candidates.join(', ')}.`);
      }
      return given;
    }
    if (candidates.length === 1) return candidates[0]!;
    throw this.fail(
      `tactiql: the fixture's object at ${at} in ${run.name} is a ${declared}, which can be ${listed(candidates)}: ` +
        `give it __typename ('${candidates[0]}', say).`,
    );
  }
}

/** A response path by field names, with list positions: `thread.related[0].author`. */
function shownPath(path: readonly (string | number)[], names: readonly string[]): string {
  let field = 0;
  let out = '';
  for (const step of path) out += typeof step === 'number' ? `[${step}]` : `${out ? '.' : ''}${names[field++] ?? step}`;
  return out;
}

const listed = (names: readonly string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`);

function describe(value: unknown): string {
  if (Array.isArray(value)) return 'a list';
  if (value === null) return 'null';
  return typeof value === 'object' ? 'an object' : `${typeof value} ${JSON.stringify(value)}`;
}

/** The operation definition, fragments and variables (with their defaults) of an operation. */
function prepare(operation: Operation): { definition: Definition; run: Run } | Error {
  const definitions = (operation.query as unknown as { definitions: readonly Definition[] }).definitions;
  const definition = definitions.find((candidate) => candidate.kind === 'OperationDefinition');
  if (!definition) {
    return new Error(
      'tactiql: mockClient() answers an operation by reading its document, and this build stripped the documents ' +
        '(persisted.stripDocuments): tests need a development build. Run them with NODE_ENV other than production, ' +
        "or set stripDocuments: 'production' (the default keeps them).",
    );
  }
  const variables: Record<string, unknown> = { ...(operation.variables as Record<string, unknown> | undefined) };
  for (const variable of definition.variableDefinitions ?? []) {
    const name = variable.variable.name.value;
    if (variables[name] === undefined && variable.defaultValue) variables[name] = valueOf(variable.defaultValue, {});
  }
  const fragments = new Map(definitions.filter((candidate) => candidate.kind === 'FragmentDefinition').map((fragment) => [fragment.name!.value, fragment]));
  return { definition, run: { name: definition.name?.value ?? 'the operation', variables, fragments, errors: [] } };
}

/**
 * The selections of `selections` that lead down `path` (response keys), through inline fragments
 * and fragment spreads (each kept as an inline fragment on its type), with `leaf` at its end.
 */
function down(selections: readonly Selection[], path: readonly string[], fragments: ReadonlyMap<string, Definition>, leaf: readonly Selection[]): readonly Selection[] | undefined {
  const [step, ...rest] = path;
  for (const selection of selections) {
    if (selection.kind === 'Field' && (selection.alias?.value ?? selection.name?.value) === step) {
      const inner = rest.length ? down(selection.selectionSet?.selections ?? [], rest, fragments, leaf) : leaf;
      if (inner) return [{ ...selection, selectionSet: { selections: inner } }];
      continue;
    }
    const definition = selection.kind === 'FragmentSpread' ? fragments.get(selection.name!.value) : undefined;
    const set = selection.kind === 'InlineFragment' ? selection.selectionSet?.selections : definition?.selectionSet.selections;
    if (!set) continue;
    const inner = down(set, path, fragments, leaf);
    if (inner) return [{ kind: 'InlineFragment', typeCondition: selection.typeCondition ?? definition?.typeCondition, directives: selection.directives?.filter((directive) => directive.name.value !== 'defer'), selectionSet: { selections: inner } } as Selection];
  }
  return undefined;
}

function asyncIterable(value: unknown): AsyncIterable<unknown> | undefined {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value ? (value as AsyncIterable<unknown>) : undefined;
}

/**
 * A urql client that answers from a fixture: `mockClient(table, { query: { viewer: { … } } })`.
 * Use the generated `mockClient` of `graphql.testing.ts`, which passes the schema's table.
 */
export function mockClient(table: SchemaTable, fixture: MockFixture<unknown, unknown, unknown>, options: MockClientOptions = {}): Client {
  // A fixture's mistake fails the test where it is made, not where the screen shows the failed request.
  const said = new Set<string>();
  const executor = new Executor(table, (error) => {
    if (said.has(error.message)) return;
    said.add(error.message);
    if (options.onFixtureError) options.onFixtureError(error);
    else void Promise.reject(error);
  });

  /** The result of an operation over a root of the fixture: once, or once per event of a subscription. */
  const answer = async (operation: Operation, root: object, kind: 'query' | 'mutation' | 'subscription', rootType: string, emit: (result: OperationResult) => void, live: () => boolean, onEnd: (end: () => void) => void) => {
    const prepared = prepare(operation);
    if (prepared instanceof Error) return emit(makeErrorResult(operation, prepared));
    const { definition, run } = prepared;
    // A `<Later>`'s retry of one part (see parts.ts): answered from the fixture as its query would answer it there.
    const asked = (operation.context as { tactiqlPart?: PartAsked }).tactiqlPart;
    if (asked && kind === 'query') return emit(await partAnswer(operation, asked, definition, run, root, rootType));
    /** The last result handed out: a subscription's end hands it out again, as urql's subscription exchange does. */
    let last: OperationResult | undefined;
    const send = (result: OperationResult) => emit((last = result));
    const respond = async (source: object, fresh: Run) => {
      try {
        let data: Record<string, unknown> | null;
        try {
          data = await executor.object(fresh, definition.selectionSet.selections, source, rootType, []);
        } catch (error) {
          if (!(error instanceof Bubble)) throw error;
          data = null;
        }
        const parts = fresh.parts;
        if (!parts?.length || data === null) {
          if (live()) send(makeResult(operation, fresh.errors.length ? { data, errors: fresh.errors } : { data }));
          return;
        }
        await inParts(data, fresh, parts);
      } catch (error) {
        if (!live()) return;
        if (isNetworkError(error)) send(makeErrorResult(operation, error as Error));
        else send(makeResult(operation, { data: null, errors: [{ message: (error as Error).message }] }));
      }
    };
    /**
     * A query's `@defer` parts, each once its fields settle (a part a part defers comes after it):
     * the first result has the rest, with `hasNext`; each part merges into new objects on its path,
     * with the errors it brought after those before. A field that throws fails its part: a nullable
     * one is null with its error, a non-null one leaves the part out, with its error.
     */
    const inParts = async (first: Record<string, unknown>, fresh: Run, parts: Part[]) => {
      let data = first;
      const errors = [...fresh.errors];
      let running = 0;
      if (live()) send(makeResult(operation, { data, ...(errors.length ? { errors } : {}), hasNext: true }));
      await new Promise<void>((done) => {
        const start = (part: Part) => {
          running++;
          const own: Run = { ...fresh, errors: [], parts: [] };
          void executor
            .object(own, part.selections, part.source, part.typename, part.path, part.names)
            .then((value) => value, (error: unknown) => {
              if (!(error instanceof Bubble)) own.errors.push({ message: error instanceof Error ? error.message : String(error), path: part.path });
              return undefined;
            })
            .then((value) => {
              running--;
              if (value) data = mergeAt(data, part.path, value) as Record<string, unknown>;
              errors.push(...own.errors);
              // What this part defers comes after it.
              if (value) own.parts!.forEach(start);
              if (live()) send(makeResult(operation, { data, ...(errors.length ? { errors } : {}), hasNext: running > 0 }));
              if (!running) done();
            });
        };
        parts.forEach(start);
      });
    };
    if (kind !== 'subscription') return respond(root, kind === 'query' && options.defer !== false ? { ...run, parts: [] } : run);
    // A subscription: its one root field gives events; each is answered as the field's value.
    const field = definition.selectionSet.selections.find((selection) => selection.kind === 'Field' && selection.name!.value !== '__typename');
    const name = field?.name?.value;
    if (!field || !name || !(name in root)) {
      return emit(makeResult(operation, { data: null, errors: [{ message: `tactiql: ${run.name} subscribes to ${name}, and the mock client's fixture has no "${name}" under subscription.` }] }));
    }
    // A function that throws, or events that fail, are an error at the field, as a server's
    // subscribe resolver's are; `networkError()` fails the subscription.
    // The error ends the stream (`hasNext: false`).
    const failed = (error: unknown) => {
      if (isNetworkError(error)) throw error;
      if (live()) emit(makeResult(operation, { errors: [{ message: error instanceof Error ? error.message : String(error), path: [field.alias?.value ?? name] }], hasNext: false }));
    };
    let events: unknown = (root as Record<string, unknown>)[name];
    try {
      if (typeof events === 'function') events = (events as (args: unknown) => unknown).call(root, executor.argumentsOf(run, rootType, field));
    } catch (error) {
      return failed(error);
    }
    const iterable = asyncIterable(events);
    /** The events ended: the last result again with `hasNext: false`, as urql's subscription exchange ends a stream (`for await` and `toPromise()` finish). */
    const end = () => {
      if (live() && last?.hasNext) emit({ ...last, hasNext: false });
    };
    if (!iterable) return respond({ ...root, [name]: events }, run).then(end);
    // Each event in turn. When the subscription ends first, the iterator is closed at once,
    // also while it waits for its next event, so what produces the events can stop.
    const iterator = iterable[Symbol.asyncIterator]();
    let finished = false;
    const close = () => {
      if (finished) return;
      finished = true;
      void Promise.resolve().then(() => iterator.return?.()).catch(() => {
        // Nobody listens any more: a generator that throws as it is closed has no one to tell.
      });
    };
    onEnd(close);
    while (live()) {
      let step: IteratorResult<unknown>;
      try {
        step = await iterator.next();
      } catch (error) {
        finished = true;
        return failed(error);
      }
      if (step.done) {
        finished = true;
        return end();
      }
      if (!live()) break;
      await respond({ ...root, [name]: step.value }, { ...run, errors: [] });
    }
    close();
  };

  /**
   * A part's retry, answered as its query would answer the part: the query's fields down to the
   * part's object (with the query's variables), and there the retry's selection. So a test needs no
   * fixture of `node` or of the field the retry asks by: the query's fixture answers it.
   */
  const partAnswer = async (operation: Operation, asked: PartAsked, definition: Definition, own: Run, root: object, rootType: string): Promise<OperationResult> => {
    const parent = prepare(asked.query);
    if (parent instanceof Error) return makeErrorResult(operation, parent);
    const leaf = asked.by === 'root' ? definition.selectionSet.selections : (definition.selectionSet.selections[0]?.selectionSet?.selections ?? []);
    const fragments = new Map([...parent.run.fragments, ...own.fragments]);
    const selections = asked.path.length ? down(parent.definition.selectionSet.selections, asked.path.map(String), fragments, leaf) : leaf;
    const run: Run = { name: own.name, variables: parent.run.variables, fragments, errors: [] };
    let data: Record<string, unknown> | null;
    try {
      data = await executor.object(run, selections ?? [], root, rootType, []);
    } catch (error) {
      if (isNetworkError(error)) return makeErrorResult(operation, error as Error);
      if (!(error instanceof Bubble)) return makeResult(operation, { data: null, errors: [{ message: (error as Error).message }] });
      data = null;
    }
    let object: unknown = data;
    for (const step of asked.path) object = typeof object === 'object' && object !== null ? (object as Record<string, unknown>)[step] : undefined;
    const errors = run.errors.map((error) => ({ ...error, path: asked.by === 'root' ? error.path : [asked.by, ...error.path.slice(asked.path.length)] }));
    const answer = asked.by === 'root' ? object ?? null : { [asked.by]: object ?? null };
    return makeResult(operation, errors.length ? { data: answer, errors } : { data: answer });
  };

  const exchange: Exchange = () => (operations$) => {
    const shared = pipe(operations$, share);
    return pipe(
      shared,
      filter((operation) => operation.kind !== 'teardown'),
      mergeMap((operation) => pipe(
        make<OperationResult>((observer) => {
          let open = true;
          let end: (() => void) | undefined;
          const kind = operation.kind as 'query' | 'mutation' | 'subscription';
          const root = fixture[kind] as object | undefined;
          const rootType = table.roots[kind];
          const live = () => open;
          void (async () => {
            // Never synchronously: `make` hands out results only once its sink has started.
            await Promise.resolve();
            if (!open) return;
            if (!root || !rootType) {
              observer.next(makeResult(operation, { data: null, errors: [{ message: `tactiql: ${operation.kind} ${(prepare(operation) as { run?: Run }).run?.name ?? ''} reached the mock client, and its fixture has no ${operation.kind}: give mockClient({ ${operation.kind}: { … } }).` }] }));
            } else {
              await answer(operation, root, kind, rootType, (result) => observer.next(result), live, (close) => (end = close));
            }
            if (open) observer.complete();
          })().catch((error) => {
            if (open) {
              observer.next(makeErrorResult(operation, error as Error));
              observer.complete();
            }
          });
          return () => {
            open = false;
            end?.();
          };
        }),
        takeUntil(pipe(shared, filter((other) => other.kind === 'teardown' && other.key === operation.key))),
      )),
    );
  };

  // Made as connect(options) makes its client, the fixture where the network would be: <Hydrate api>
  // sends what connect(mockClient()) fetched, and a mockClient() Provider restores what a server sent.
  const client = createClient({
    url: 'http://tactiql.mock/graphql',
    exchanges: [...(options.exchanges ?? [cacheExchange]), exchange],
    ...(options.requestPolicy ? { requestPolicy: options.requestPolicy } : {}),
    ...(options.session !== undefined ? { session: options.session } : {}),
    ...(options.directives !== undefined ? { directives: options.directives } : {}),
  });
  mockClients.add(client);
  return client;
}
