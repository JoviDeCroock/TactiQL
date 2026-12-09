/**
 * Fixtures for tests: `mock<Todo>({ text: 'Write tests' })` is data to pass to a
 * component that receives schema data, without a query.
 *
 * The compiler lets data made in the code reach such a component (it selects nothing),
 * but the compiled component reads a field with arguments by its response key:
 * `todo.comments({ first: 3 })` becomes `todo.comments_253c1bf9`. A mock answers that read
 * from the field it names, `comments`, given as a value or as a function of the
 * arguments. In development builds (`verify`, on wherever Vite serves, tests included)
 * the compiled read hands the mock the arguments the component passes; elsewhere the
 * function gets `{}`.
 *
 * Reading a field the fixture does not have throws, naming it, like the development
 * guard does for query data: a test never passes because a field was silently undefined.
 * A custom scalar's value is not schema data: the fields named in `scalars` (as
 * `nogql print --fixture` lists them) are returned as they are given.
 */
import type { Client, Operation, OperationResult } from '@urql/core';
import { subscribe } from 'wonka';
import { isProbe, liveMocks, mockReads } from './guard.ts';
import { mockClient as $mockClient, networkError } from './mock-client.ts';
import type { MockClientOptions, MockFixture, SchemaTable } from './mock-client.ts';
import { listen, nameOf, tagOf, type RequestCause, type RequestReason } from './reasons.ts';
export { REQUEST_REASONS, type RequestCause, type RequestReason, type RequestTag } from './reasons.ts';
import type { Live, LiveFeed } from './signals.ts';

/**
 * Any part of a schema type: each field optional, a field with arguments given as its
 * value or as a function of its arguments, lists and nested objects alike.
 */
export type Fixture<T> = T extends (args: infer A) => infer R
  ? Fixture<R> | ((args: NonNullable<A>) => Fixture<R>)
  : T extends string | number | boolean | bigint | symbol | null | undefined
    ? T
    : T extends readonly (infer E)[]
      ? readonly Fixture<E>[]
      : T extends object
        ? { readonly [K in keyof T]?: Fixture<T[K]> }
        : T;

/** A response key of a field with arguments: the field name and a hash of how they print. */
const ALIAS = /^(.+)_[0-9a-f]{8}$/;

/** What a fixture says about itself besides its data. */
export interface MockOptions {
  /**
   * The fields whose values are custom scalars, as paths of field names from the
   * fixture (lists left out): `['price', 'comments.postedAt']`. Their values are returned
   * as they are, so reading a member a scalar object lacks is `undefined`, as it is in
   * query data, and not an error. `nogql print --fixture` lists the ones it prints.
   */
  scalars?: readonly string[];
}

interface State {
  /** Where the object is, for messages: `comments(…).author`. */
  path: readonly string[];
  /** The field names on the way to it, lists left out: what `scalars` names. */
  fields: readonly string[];
  scalars: ReadonlySet<string>;
  /** The arguments of the read about to be made, from the compiled code (see `mockReads`). */
  pending: { key: string; args: unknown } | undefined;
}

const proxies = new WeakMap<object, object>();

/**
 * Data for a component that receives schema data, in a test: `mock<Todo>({ id: '1', text: 'x' })`.
 * A field with arguments may be a function of them: `{ avatar: ({ size }) => `/a/${size}.png` }`.
 * Reading a field the fixture lacks throws; `nogql print --fixture <Component>` prints
 * every field a component reads, as a `mock()` call to start from.
 */
export function mock<T>(data: Fixture<T>, options: MockOptions = {}): T {
  return wrap(data, [], [], new Set(options.scalars ?? [])) as T;
}

function wrap(value: unknown, path: readonly string[], fields: readonly string[], scalars: ReadonlySet<string>): unknown {
  if (typeof value !== 'object' || value === null) return value;
  // Plain objects and lists are schema data; anything else (a `Date` for a custom scalar) is a value as it is.
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null && !Array.isArray(value)) return value;
  const known = proxies.get(value);
  if (known) return known;
  const state: State = { path, fields, scalars, pending: undefined };
  const proxy = new Proxy(value, {
    get(target, key, receiver) {
      if (typeof key !== 'string') return Reflect.get(target, key, receiver);
      const pending = state.pending;
      state.pending = undefined;
      const args = pending?.key === key ? pending.args : undefined;
      if (key in target) return answer(target, key, key, args, state);
      const field = ALIAS.exec(key)?.[1];
      if (field !== undefined && field in target) return answer(target, field, key, args, state);
      if (isProbe(key)) return undefined;
      const where = state.path.length ? ` at ${state.path.join('.')}` : '';
      const name = field === undefined ? `"${key}"` : `"${field}" (read with arguments, as ${key})`;
      throw new Error(
        `nogql: the component reads ${name}${where}, but the fixture passed to mock() has no "${field ?? key}". ` +
          'Add it to the fixture: `nogql print --fixture <Component>` prints every field the component reads.',
      );
    },
  });
  proxies.set(value, proxy);
  mockReads.set(proxy, (key, args) => void (state.pending = { key, args }));
  return proxy;
}

/** A field of a fixture: its value, or what its function returns for the arguments of the read. */
function answer(target: object, field: string, key: string, args: unknown, state: State): unknown {
  const value = Reflect.get(target, field);
  const own = !Array.isArray(target) && Object.hasOwn(target, field);
  const result = own && typeof value === 'function' ? (value as (args: unknown) => unknown)(args ?? {}) : value;
  if (typeof value === 'function' && !own) return value; // an array method, say
  // An item of a list is at the list's field; a custom scalar's value is not wrapped.
  const item = Array.isArray(target);
  const fields = item ? state.fields : [...state.fields, field];
  if (!item && state.scalars.has(fields.join('.'))) return result;
  return wrap(result, [...state.path, key === field ? field : `${field}(…)`], fields, state.scalars);
}

/** What `mockLive()` sets besides the data. */
export interface MockLiveState {
  /** `false` unless given. */
  loading?: boolean;
  error?: Error | undefined;
}

const mockedLives = new Set<object>();

/**
 * Vitest's `onTestFinished`, when the tests run in Vitest: `mockLive()` undoes itself when the
 * test that called it finishes, whether Vitest's hooks are globals or imported. (A hook added
 * while a test runs is not run for it: `afterEach` there would be too late.)
 */
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
const vitest = 'vitest';
const onTestFinished = env?.VITEST
  ? ((await import(/* @vite-ignore */ vitest).catch(() => undefined)) as { onTestFinished?: (fn: () => void) => void } | undefined)?.onTestFinished
  : undefined;
// Another runner with a global `afterEach` (Jest): `restoreLive` after each test, added once,
// when the test file loads this module.
const globalAfterEach = (globalThis as { afterEach?: (fn: () => void) => void }).afterEach;
if (!onTestFinished && typeof globalAfterEach === 'function') {
  try {
    globalAfterEach(restoreLive);
  } catch {
    // Loaded where hooks cannot be added: `restoreLive()` by hand.
  }
}

/**
 * Puts data in a live query of `api.live()` for a test, without a client:
 * `mockLive(current, mock<Todo>({ text: 'Write tests' }))`. Its `data`, `loading` and `error`
 * show what is given (`loading` false unless given) and nothing is requested until it is
 * undone. Undone by the function it returns, by `restoreLive()`, and when the test that
 * called it finishes: in Vitest, with its hooks imported or globals; in another runner with a
 * global `afterEach` (Jest), after each test.
 * `nogql print --fixture <Component>` prints the call for each live query a component reads.
 */
export function mockLive<T>(feed: LiveFeed<T>, pages: readonly T[] | undefined, state?: MockLiveState): () => void;
export function mockLive<T>(live: Live<T>, data: T | undefined, state?: MockLiveState): () => void;
export function mockLive<T>(live: Live<T> | LiveFeed<T>, data: unknown, state: MockLiveState = {}): () => void {
  const set = liveMocks.get(live);
  if (!set) throw new Error('nogql: mockLive() takes what api.live() returns.');
  set({ data, loading: state.loading ?? false, error: state.error });
  mockedLives.add(live);
  const undo = () => {
    if (!mockedLives.delete(live)) return;
    set(undefined);
  };
  try {
    onTestFinished?.(undo);
  } catch {
    // Not in a test (a `beforeAll`, a `describe` body): undone by `restoreLive()` or `undo`.
  }
  return undo;
}

/** Undoes every `mockLive()`: the live queries show what their client answers again. */
export function restoreLive(): void {
  for (const live of [...mockedLives]) {
    mockedLives.delete(live);
    liveMocks.get(live)?.(undefined);
  }
}

export { networkError };
export type { Answer, Answered, InputSpec, MockClientOptions, MockFixture, SchemaTable, SubscriptionAnswer } from './mock-client.ts';

/** `mockClient` bound to a schema's table, as `graphql.testing.ts` exports it; with `networkError` on it. */
export interface MockClient<F> {
  /**
   * A fixture kept in a `const` loses its literal types (`status: 'OPEN'` becomes `string`), and
   * then is not one: the string in this union is what the type error's first line shows of it.
   */
  (fixture: F | 'in a const, write: const fixture = { ... } satisfies ClientFixture', options?: MockClientOptions): import('@urql/core').Client;
  /** An error that fails the request as a network error, when a field function of the fixture throws or rejects with it. */
  networkError: typeof networkError;
}

/**
 * Binds `mockClient` to a schema: what the generated `graphql.testing.ts` does,
 * `export const mockClient = bindMockClient<$Fixture>(table)`. A test imports that one.
 */
export function bindMockClient<F extends MockFixture<unknown, unknown, unknown>>(table: SchemaTable): MockClient<F> {
  const bound = (fixture: F | string, options?: MockClientOptions) => {
    if (typeof fixture !== 'object' || fixture === null) throw new TypeError('nogql: mockClient() takes a fixture: mockClient({ query: { ... } }), or a const written as const fixture = { ... } satisfies ClientFixture.');
    return $mockClient(table, fixture, options);
  };
  return Object.assign(bound, { networkError });
}

/** The unbound form: `mockClient(table, fixture, options)`. */
export { $mockClient as mockClientOf };
// ---------------------------------------------------------------------------
// Why did it fetch?
// ---------------------------------------------------------------------------

/**
 * An operation nogql started on the client (see `RequestReason`). That is not an HTTP
 * request: a cache may answer it. `outcome` says which, once the answer arrived: count
 * requests by filtering on `network`.
 */
export interface RequestEntry {
  /** From 1, in this log (also after `clear()`). */
  readonly id: number;
  readonly kind: 'query' | 'page' | 'mutation' | 'subscription';
  /** The operation's name; a mutation's is its field, as the code calls it (`approveDraft`). */
  readonly operation: string;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly reason: RequestReason;
  readonly cause?: RequestCause | undefined;
  /** The `id` of the entry whose answer caused this one; none when that one came before the log started. */
  readonly after?: number | undefined;
  /**
   * `network` once its request went out (also when urql lets go of it before the answer:
   * the server saw it), `cache` once the cache answered (also a `cache-only` read that
   * missed, and the answer to another operation's request that Graphcache hands to the
   * newest of the key), `failed` once the answer is an error without data; `cancelled` when
   * urql let go of it before any of that (a render that suspended and started over, an unmount).
   */
  outcome?: 'network' | 'cache' | 'failed' | 'cancelled';
  /** For people: free to change between versions. */
  readonly detail?: string | undefined;
  /**
   * A mutation's entry: the mounted queries urql's document cache would have asked again
   * because of its result, left alone because the result patched them (`rule`: `patched`,
   * or `holds none of its objects` for a query on another object). See `cause.rule` for
   * those it asked again.
   */
  skipped?: { readonly operation: string; readonly variables: Readonly<Record<string, unknown>>; readonly rule: string }[];
}

/** What `requestLog()` returns: the entries so far, in the order the operations were sent to the exchanges. */
export interface RequestLog extends Array<RequestEntry> {
  /** Forgets the entries so far. */
  clear(): void;
  /** Stops listening. */
  stop(): void;
  /**
   * The entries as lines (`lineOf`), for a test to compare as strings. An entry that was no
   * request ends in its outcome: `[cache]`, `[cancelled]`.
   */
  lines(): string[];
}

/**
 * What an answer says of its request: `failed` when it has no data, with errors or without
 * (the call fails either way, see `failureOf`), unless it is a `cache-only` read that missed;
 * `cache` when a cache gave it (a `cache-only` read never reaches the network); `network`
 * otherwise.
 */
function outcomeOf(result: OperationResult): NonNullable<RequestEntry['outcome']> {
  const data = typeof result.data === 'object' && result.data !== null;
  const cacheOnly = result.operation.context.requestPolicy === 'cache-only';
  if (!data && (result.error || !cacheOnly)) return 'failed';
  return cacheOnly || result.operation.context.meta?.cacheOutcome === 'hit' ? 'cache' : 'network';
}

/**
 * One line for an entry, in a stable form: `mutation approveDraft`,
 * `query ProjectDetailsQuery (refetch) after 1`,
 * `page DraftQueue_feedPagesQuery (consistency: page one changed) after 2`.
 */
export function lineOf(entry: RequestEntry): string {
  const what = entry.reason === 'consistency' ? entry.cause?.rule
    : entry.reason === 'refetch' || entry.reason === 'stale' ? (entry.cause?.name !== entry.reason ? entry.cause?.name : undefined)
      : entry.reason === 'mutation' || entry.reason === 'subscription' ? entry.cause?.name
        : undefined;
  const reason = entry.reason === 'call' ? '' : ` (${entry.reason}${what ? `: ${what}` : ''})`;
  return `${entry.kind} ${entry.operation}${reason}${entry.after !== undefined ? ` after ${entry.after}` : ''}`;
}

/**
 * Every operation nogql starts on the client from now on, why (`reason`, `cause`), and
 * what answered it (`outcome`): hooks, feeds, live queries, `api.*`, and what urql's
 * cache asks again by itself. Given `print` (`console.log`), it prints one line per entry
 * instead of keeping them. Development and tests: it keeps variables.
 */
export function requestLog(client: Client, print?: (line: string) => void): RequestLog {
  const log = [] as unknown as RequestLog;
  /** Entries by `context.nogql.id`. */
  const byId = new Map<number, RequestEntry>();
  /** Tags whose entries `clear()` removed: their operations are not logged again, nor linked to. */
  const cleared = new Set<number>();
  /**
   * Outcomes of answers that came before their entry: a cache answers an operation as it
   * passes the exchanges, before the log hears of the operation.
   */
  const early = new Map<number, NonNullable<RequestEntry['outcome']>>();
  /** Operations answered (`context.nogql.id`): their first answer is their outcome. */
  const answered = new Set<number>();
  /**
   * Operations whose request went out (their `fetch` was called), once the client's
   * transport is known to call it (`reported`): an answer to another operation is one
   * Graphcache handed over from another operation's request (the newest of the key gets it).
   */
  const sent = new Set<number>();
  let reported = false;
  let next = 0;
  /**
   * Operations urql tore down (`context.nogql.id`): one dispatched again (a reader subscribes
   * again to the source it had) is another entry, with the reason it was made for. What is
   * heard of it meanwhile (a cache answers as the operation passes, before the log hears of
   * it) waits in `early` for that entry.
   */
  const ended = new Set<number>();
  const settle = (id: number, outcome: NonNullable<RequestEntry['outcome']>, request: boolean) => {
    const entry = byId.get(id);
    if (!entry || ended.has(id)) {
      // An answer that still comes for an operation urql let go of before its request went
      // out makes it a request after all (a transport without fetch tells no request).
      if (entry?.outcome === 'cancelled' && (request || outcome === 'network')) entry.outcome = outcome;
      else if (!early.has(id) || request) early.set(id, outcome);
      return;
    }
    if (request ? !entry.outcome || entry.outcome === 'cancelled' : !answered.has(id)) entry.outcome = outcome;
    if (!request) answered.add(id);
  };
  const stopListening = listen(client, {
    // A request that went out is one, answered or not (yet): urql may let go of it, the
    // server saw it. Its answer may still make it `failed`.
    sent(operation) {
      const tag = tagOf(operation);
      if (!tag || cleared.has(tag.id)) return;
      reported = true;
      sent.add(tag.id);
      settle(tag.id, 'network', true);
    },
    skipped(mutation, operation, variables, rule) {
      const entry = mutation === undefined ? undefined : byId.get(mutation);
      if (entry) (entry.skipped ??= []).push({ operation, variables, rule });
    },
    result(result) {
      const tag = tagOf(result.operation);
      if (!tag || result.stale || cleared.has(tag.id)) return;
      const outcome = outcomeOf(result);
      // A transport without fetch (a WebSocket) tells no request: its answers do. Otherwise
      // an answer to an operation whose request never went out is one Graphcache handed over.
      settle(tag.id, outcome === 'network' && reported && !sent.has(tag.id) && result.operation.kind !== 'subscription' ? 'cache' : outcome, false);
    },
    // Logged as the cache's before it was known to be a mutation's (Graphcache asks while it writes the result).
    attributed(tag) {
      const entry = byId.get(tag.id) as { -readonly [K in keyof RequestEntry]: RequestEntry[K] } | undefined;
      if (!entry) return;
      entry.reason = tag.reason;
      entry.cause = tag.cause;
      if (tag.detail) entry.detail = tag.detail;
      const after = tag.after === undefined ? undefined : byId.get(tag.after)?.id;
      if (after !== undefined) entry.after = after;
    },
  });
  const subscription = subscribe((operation: Operation) => {
    const tag = tagOf(operation);
    if (!tag || cleared.has(tag.id)) return;
    if (operation.kind === 'teardown') {
      const entry = byId.get(tag.id);
      if (entry && !entry.outcome) entry.outcome = 'cancelled';
      if (entry) ended.add(tag.id);
      sent.delete(tag.id);
      return;
    }
    if (byId.has(tag.id) && !ended.has(tag.id)) return;
    ended.delete(tag.id);
    answered.delete(tag.id);
    const after = tag.after === undefined ? undefined : byId.get(tag.after)?.id;
    const entry: RequestEntry = {
      id: ++next,
      kind: operation.kind === 'query' && tag.page ? 'page' : (operation.kind as RequestEntry['kind']),
      operation: nameOf(operation),
      variables: operation.variables as Record<string, unknown>,
      reason: tag.reason,
      ...(tag.cause ? { cause: tag.cause } : {}),
      ...(after !== undefined ? { after } : {}),
      ...(tag.detail ? { detail: tag.detail } : {}),
    };
    const outcome = early.get(tag.id);
    if (outcome) {
      entry.outcome = outcome;
      if (outcome !== 'network' || !sent.has(tag.id)) answered.add(tag.id);
      early.delete(tag.id);
    }
    byId.set(tag.id, entry);
    if (print) print(lineOf(entry));
    else log.push(entry);
  })(client.operations$);
  Object.defineProperties(log, {
    clear: { value: () => {
      log.splice(0);
      for (const id of byId.keys()) cleared.add(id);
      byId.clear();
      early.clear();
    } },
    stop: { value: () => {
      subscription.unsubscribe();
      stopListening();
    } },
    lines: { value: () => log.map((entry) => entry.outcome === 'cache' || entry.outcome === 'cancelled' ? `${lineOf(entry)} [${entry.outcome}]` : lineOf(entry)) },
  });
  return log;
}
