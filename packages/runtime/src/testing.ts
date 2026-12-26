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
 * `tactiql print --fixture` lists them) are returned as they are given.
 */
import type { Client, Operation, OperationResult } from '@urql/core';
import { subscribe } from 'wonka';
import { isProbe, liveMocks, mockReads } from './guard.ts';
import { mockClient as $mockClient, networkError } from './mock-client.ts';
import { forgetBoundaries } from './hydration.ts';
import type { MockClientOptions, MockFixture, SchemaTable } from './mock-client.ts';
import type { DirectiveValues } from './directives.ts';
import { onSuperseded } from './ledger.ts';
import { installFeeds } from './feeds.ts';
import { installLists } from './lists.ts';
import { installMutations } from './mutations.ts';
import { installPatches } from './patches.ts';
import { installNames } from './names.ts';
import { installLater } from './later.ts';
import { installApiCalls } from './api-calls.ts';
import { isPeek, isSentByServer, keptPatches, listen, nameOf, seesForwards, tagOf, type Listener, type RequestCause, type RequestReason } from './reasons.ts';
export { REQUEST_REASONS, type RequestCause, type RequestReason, type RequestTag } from './reasons.ts';

// Fixtures and logs of feeds that no compiled code started yet (see features.ts).
installFeeds();
installMutations();
installLists();
installPatches();
installNames();
installLater();
installApiCalls();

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
   * query data, and not an error. `tactiql print --fixture` lists the ones it prints.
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
 * Reading a field the fixture lacks throws; `tactiql print --fixture <Component>` prints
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
        `tactiql: the component reads ${name}${where}, but the fixture passed to mock() has no "${field ?? key}". ` +
          'Add it to the fixture: `npx --no -- tactiql print --fixture <Component>` prints every field the component reads.',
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

/**
 * What `api.live()` returns, as `mockLive()` takes it: by its shape, so these types do not
 * need `@preact/signals-core` in an app that does not use signals (its `tsc` without
 * `skipLibCheck` reads them through the generated `graphql.testing.ts`).
 */
export interface LiveLike<T> {
  readonly data: { readonly value: T | undefined };
  readonly loading: { readonly value: boolean };
  readonly error: { readonly value: Error | undefined };
  dispose(): void;
}

/** What `api.live()` of a feed definition returns, as `mockLive()` takes it: by its shape, as `LiveLike`. */
export interface LiveFeedLike<T> {
  readonly pages: { readonly value: readonly T[] };
  readonly hasMore: { readonly value: boolean };
  readonly loading: { readonly value: boolean };
  readonly error: { readonly value: Error | undefined };
  dispose(): void;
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
  ? ((await import(/* @vite-ignore */ vitest).catch(() => {
      // `VITEST` is set and the package is not found from here: `afterEach`, below.
    })) as { onTestFinished?: (fn: () => void) => void } | undefined)?.onTestFinished
  : undefined;
// Another runner with a global `afterEach` (Jest): `restoreLive` after each test, added once,
// when the test file loads this module.
const globalAfterEach = (globalThis as { afterEach?: (fn: () => void) => void }).afterEach;
if (!onTestFinished && typeof globalAfterEach === 'function') {
  try {
    globalAfterEach(() => {
      restoreLive();
      resetHydration();
    });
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
 * `tactiql print --fixture <Component>` prints the call for each live query a component reads.
 */
export function mockLive<T>(feed: LiveFeedLike<T>, pages: readonly T[] | undefined, state?: MockLiveState): () => void;
export function mockLive<T>(live: LiveLike<T>, data: T | undefined, state?: MockLiveState): () => void;
export function mockLive<T>(live: LiveLike<T> | LiveFeedLike<T>, data: unknown, state: MockLiveState = {}): () => void {
  const set = liveMocks.get(live);
  if (!set) throw new Error('tactiql: mockLive() takes what api.live() returns.');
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
export type { Answer, Answered, ExactFixture, InputSpec, MockClientOptions, MockFixture, SchemaTable, SubscriptionAnswer } from './mock-client.ts';

/**
 * Each test is a new page for `<Hydrate>`: the browser remembers the client of a tab's last
 * boundary, and a boundary under another client later is a switch to another account (what
 * the server sent is not restored into it, see the guide's Server components). Forgets it:
 * done when a test that made a `mockClient()` finishes (in Vitest), or after each test (in a
 * runner with a global `afterEach`, Jest). A test that mounts `<Hydrate>` with clients of
 * its own, one test after another in a file, calls it in an `afterEach`.
 */
export function resetHydration(): void {
  forgetBoundaries();
}

/** A test made a mockClient: the page of `<Hydrate>` ends with it (see `resetHydration`). */
function newPage(): void {
  try {
    onTestFinished?.(resetHydration);
  } catch {
    // Not in a test (a `beforeAll`, a `describe` body): `resetHydration()` by hand.
  }
}

/** `mockClient` bound to a schema's table, as `graphql.testing.ts` exports it; with `networkError` on it. */
export interface MockClient<F, D = DirectiveValues> {
  /**
   * A fixture kept in a `const` loses its literal types (`status: 'OPEN'` becomes `string`), and
   * then is not one: the string in this union is what the type error's first line shows of it
   * (`defineFixture({ ... })` keeps them, as does `{ ... } satisfies ClientFixture`). `directives`:
   * the values of the config's operation directives, typed as `connect({ directives })` takes them.
   */
  (fixture: F | 'in a const, write: const fixture = defineFixture({ ... })', options?: Omit<MockClientOptions, 'directives'> & { directives?: D }): import('@urql/core').Client;
  /** An error that fails the request as a network error, when a field function of the fixture throws or rejects with it. */
  networkError: typeof networkError;
}

/**
 * Binds `mockClient` to a schema: what the generated `graphql.testing.ts` does,
 * `export const mockClient = bindMockClient<$Fixture>(table)`. A test imports that one.
 */
export function bindMockClient<F extends MockFixture<unknown, unknown, unknown>, D = DirectiveValues>(table: SchemaTable): MockClient<F, D> {
  const bound = (fixture: F | string, options?: Omit<MockClientOptions, 'directives'> & { directives?: D }) => {
    if (typeof fixture !== 'object' || fixture === null) throw new TypeError('tactiql: mockClient() takes a fixture: mockClient({ query: { ... } }), or a const written as const fixture = { ... } satisfies ClientFixture.');
    newPage();
    // The generated `$Directives` (an interface: no index signature) is the values `connect` takes.
    return $mockClient(table, fixture, options as MockClientOptions | undefined);
  };
  return Object.assign(bound, { networkError });
}

/** The unbound form: `mockClient(table, fixture, options)`. */
export function mockClientOf(...args: Parameters<typeof $mockClient>): Client {
  newPage();
  return $mockClient(...args);
}
// ---------------------------------------------------------------------------
// Why did it fetch?
// ---------------------------------------------------------------------------

/**
 * An operation tactiql started on the client (see `RequestReason`). That is not an HTTP
 * request: a cache may answer it. `outcome` says which, once the answer arrived: count
 * requests by filtering on `network`.
 */
export interface RequestEntry {
  /** From 1 in this log, and from 1 again after `clear()`. */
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
   * `network`, `cache` (the cache answered, also a `cache-only` read that missed) or
   * `failed`, once its first answer arrived; `cancelled` when urql let go of it, or of its key,
   * before any answer (a render that suspended and started over, an unmount): a request it sent
   * was aborted (an answer that comes all the same makes it `network`, `detail` says so);
   * or when the cache asked by itself and then sent nothing (Graphcache's loop guard): tactiql
   * asked instead, in an entry of its own (`stale`, cause `dropped`, `after` this one);
   * `superseded` when it went to the network and its answer came after the answer to a request
   * of the same query and variables sent later: dropped, it showed nowhere (see ledger.ts). An
   * entry the cache answered stays `cache` when the rest of what answered it is dropped so (what
   * a server's render sent, its rest older than a poll's answer): this tab sent nothing for it.
   */
  outcome?: 'network' | 'cache' | 'failed' | 'cancelled' | 'superseded';
  /** For people: free to change between versions. */
  readonly detail?: string | undefined;
  /**
   * A mutation's entry: the mounted queries urql's document cache would have asked again
   * because of its result, left alone because the result patched them (`rule`: `patched`,
   * or `holds none of its objects` for a query on another object). See `cause.rule` for
   * those it asked again.
   */
  skipped?: { readonly operation: string; readonly variables: Readonly<Record<string, unknown>>; readonly rule: string }[];
  /**
   * A query answered in parts (`@defer`, `<Later>`): each part the response announced or
   * brought, in arrival order, with its `@defer` label and where it arrives (response keys and
   * list positions). `outcome` once it came: `arrived`, or `failed` (it came as errors only).
   * A part without one never came (the response is open, or ended without it).
   */
  parts?: RequestPart[];
}

/** A part of a response in parts (see `RequestEntry.parts`). */
export interface RequestPart {
  readonly label: string;
  readonly path: readonly (string | number)[];
  outcome?: 'arrived' | 'failed';
}

/** What `requestLog()` returns: the entries so far, in the order the operations were sent to the exchanges. */
export interface RequestLog extends Array<RequestEntry> {
  /** Forgets the entries so far. */
  clear(): void;
  /** Stops listening. */
  stop(): void;
  /**
   * What was sent, and why: the lines (`lineOf`) of the entries that went to the network (an
   * answer from it, a failure, or none yet), in order. What the cache answered and what urql
   * let go of are left out (`lines` has them). A new array at each read.
   */
  readonly sent: string[];
  /**
   * Every entry as a line (`lineOf`), for a test to compare as strings. An entry that was no
   * request ends in its outcome: `[cache]`, `[cancelled]`; under urql's document cache, a read
   * answered with what a screen that left showed `[cache: kept]`, or `[cache: kept, 2 patches]`
   * with the patches confirmed since over it. A new array at each read; a property, not a
   * method: `log.lines()` throws.
   */
  readonly lines: string[];
  /**
   * The parts of responses in parts as they came, one line each: `query TodoPageQuery: first part`,
   * `query TodoPageQuery: TodoPage_Comments at todo` (`… failed` when it came as errors only),
   * `query TodoPageQuery: complete`, or `query TodoPageQuery: ended without TodoPage_Comments at todo`
   * when its stream ended before (a connection cut). A response in one piece has none. A new array at each read.
   */
  readonly parts: string[];
}

/**
 * What an answer says of its request: `failed` when it has no data, with errors or without
 * (the call fails either way, see `failureOf`), unless it is a `cache-only` read that missed;
 * `cache` when a cache gave it (a `cache-only` read never reaches the network) or a server's
 * render sent it with data (`<Hydrate>`, a streamed part's script: this tab sent nothing); `network`
 * otherwise.
 */
function outcomeOf(result: OperationResult, server = isSentByServer(result)): NonNullable<RequestEntry['outcome']> {
  const data = typeof result.data === 'object' && result.data !== null;
  const cacheOnly = result.operation.context.requestPolicy === 'cache-only';
  if (!data && (result.error || !cacheOnly)) return 'failed';
  if (server) return 'cache';
  // A read of the cache that lacks fields (`partial`) and is not stale: Graphcache hands one out as still coming when its cache lacks a deferred part.
  const read = result.operation.context.meta?.cacheOutcome;
  return cacheOnly || read === 'hit' || read === 'partial' ? 'cache' : 'network';
}

/** An answer from the network: data or an error the cache did not read (whichever operation carries it). */
function fromNetwork(result: OperationResult, server = isSentByServer(result)): boolean {
  if (server) return false;
  const read = result.operation.context.meta?.cacheOutcome;
  return (typeof result.data === 'object' && result.data !== null || !!result.error) && read !== 'hit' && read !== 'partial';
}

/**
 * One line for an entry, in a stable form: `mutation approveDraft (call)`, `query ProjectQuery (call)`,
 * `query ProjectQuery (call: preload)`,
 * `query ProjectDetailsQuery (refetch) after 1`,
 * `page DraftQueue_feedPagesQuery (consistency: page one changed) after 2`.
 */
export function lineOf(entry: RequestEntry): string {
  const what = entry.reason === 'consistency' ? entry.cause?.rule
    : entry.reason === 'refetch' || entry.reason === 'stale' ? (entry.cause?.name !== entry.reason ? entry.cause?.name : undefined)
      : entry.reason === 'mutation' || entry.reason === 'subscription' || entry.reason === 'part' ? entry.cause?.name
        // An earlier page of a `{ previous }` feed (`loadPrevious()`).
        : entry.reason === 'page' ? entry.cause?.direction
          : entry.reason === 'call' && entry.detail?.split(', ').includes('preload') ? 'preload'
            : undefined;
  const reason = ` (${entry.reason}${what ? `: ${what}` : ''})`;
  return `${entry.kind} ${entry.operation}${reason}${entry.after !== undefined ? ` after ${entry.after}` : ''}`;
}

/**
 * What a request log (`requestLog()`) has seen of its client's operations: its entries by tag,
 * the answers that came before their entry, what is not printed yet, and which entries went
 * out. The listeners of the log (`heard`, `onOperation`) and its own methods share it.
 */
class Seen {
  readonly client: Client;
  readonly print: ((line: string) => void) | undefined;
  readonly log = [] as unknown as RequestLog;
  /** Entries by `context.tactiql.id`. */
  readonly byId = new Map<number, RequestEntry>();
  /** Tags whose entries `clear()` removed: their operations are not logged again, nor linked to. */
  readonly cleared = new Set<number>();
  /**
   * Outcomes of answers that came before their entry: a cache answers an operation as it
   * passes the exchanges, before the log hears of the operation.
   */
  readonly early = new Map<number, NonNullable<RequestEntry['outcome']>>();
  /** Of those, the ones a server's render sent (their entry's `detail` says so). */
  readonly earlyFromServer = new Set<number>();
  /** By tag: reads answered with what a screen that left showed, and the patches over it (`keptPatches`). */
  readonly kept = new Map<number, number>();
  next = 0;
  /**
   * Printing: the entries not printed yet, in order. One is printed once its reason can no
   * longer change: a microtask after it was seen (the cache's refetches of a mutation are
   * attributed in one queued before it), or at its outcome, whichever is first; never
   * before an earlier one, so the lines keep the order of the ids.
   */
  readonly unprinted: { entry: RequestEntry; ready: boolean }[] = [];
  /** The lines of `parts`, in arrival order. */
  readonly partLines: string[] = [];
  /** Per entry of a response in parts: its parts by graphql-js 17's `id`, once its first payload said it has more. */
  readonly inParts = new WeakMap<RequestEntry, Map<string, RequestPart>>();
  /** Keys a server's render sent a result of (`payload.sent`, or seen below the cache), until the client hands it out. */
  readonly sentNext = new Set<number>();
  /** Network answers handed to a read of the cache, by their data (or error): given to their request once. */
  readonly handed = new WeakSet<object>();
  /** The request key of each entry of a query (or a page). */
  readonly keyOf = new Map<RequestEntry, number>();
  /** Entries a teardown of their key cancelled (see the teardown): an answer that comes all the same says so. */
  readonly torn = new WeakSet<RequestEntry>();
  /** Entries of the cache's own asks (see `RequestTag.reasked`), and of queries that asked the network (`network-only`). */
  readonly reasked = new WeakSet<RequestEntry>();
  readonly asking = new WeakSet<RequestEntry>();
  /** Tags `afterCacheExchange()` saw forwarded before their entry was made, entries it saw forwarded, and each tag's latest entry when it was sent again. */
  readonly out = new Set<number>();
  readonly wentOut = new WeakSet<RequestEntry>();
  readonly repeated = new Map<number, RequestEntry>();

  constructor(client: Client, print: ((line: string) => void) | undefined) {
    this.client = client;
    this.print = print;
  }

  printReady(): void {
    const { unprinted, print } = this;
    while (unprinted[0]?.ready) print!(lineOf(unprinted.shift()!.entry));
  }

  settle(entry: RequestEntry): void {
    const waiting = this.unprinted.find((each) => each.entry === entry);
    if (!waiting) return;
    waiting.ready = true;
    this.printReady();
  }

  partLine(entry: RequestEntry, what: string): void {
    const line = `${entry.kind} ${entry.operation}: ${what}`;
    this.partLines.push(line);
    this.print?.(line);
  }

  /** A tag's detail names operations by their tags (`asks #12 again`): here, by their entries. */
  named(detail: string): string {
    return detail.replace(/#(\d+)/g, (whole, id: string) => {
      const entry = this.byId.get(Number(id));
      return entry ? `#${entry.id}` : whole;
    });
  }

  latest(id: number): RequestEntry | undefined {
    return this.repeated.get(id) ?? this.byId.get(id);
  }

  /** The first entry of this key before `id` that asked the network and is waiting for its answer. */
  waitingFor(key: number, id: number): RequestEntry | undefined {
    const { asking, keyOf } = this;
    return [...this.byId.values()].find((entry) => entry.id < id && !entry.outcome && asking.has(entry) && keyOf.get(entry) === key);
  }

  /** A new entry for the operation, kept (or printed once ready). */
  add(operation: Operation, tag: NonNullable<ReturnType<typeof tagOf>>, again?: string): RequestEntry {
    const { byId, keyOf, print, log, unprinted } = this;
    const after = tag.after === undefined ? undefined : byId.get(tag.after)?.id;
    const detail = [tag.detail ? this.named(tag.detail) : undefined, again].filter(Boolean).join(', ');
    const entry: RequestEntry = {
      id: ++this.next,
      kind: operation.kind === 'query' && tag.page ? 'page' : (operation.kind as RequestEntry['kind']),
      operation: nameOf(operation),
      variables: operation.variables as Record<string, unknown>,
      reason: tag.reason,
      ...(tag.cause ? { cause: tag.cause } : {}),
      ...(after !== undefined ? { after } : {}),
      ...(detail ? { detail } : {}),
    };
    if (operation.kind === 'query' && again) keyOf.set(entry, operation.key);
    if (!print) log.push(entry);
    else {
      unprinted.push({ entry, ready: false });
      queueMicrotask(() => this.settle(entry));
    }
    return entry;
  }
}

const partName = (part: RequestPart) => `${part.label}${part.path.length ? ` at ${part.path.join('.')}` : ''}${part.outcome === 'failed' ? ' failed' : ''}`;

/** What a request log hears of the exchanges (reasons.ts): parts of answers, answers, and what the cache forwarded. */
function heard(seen: Seen): Listener {
  const { client, print, byId, cleared, early, earlyFromServer, kept, inParts, sentNext, handed, keyOf, torn, reasked, out, wentOut, repeated } = seen;
  return {
    payload(operation, payload) {
      // What a server's render sent (hydration.ts): no request of this tab, so no entry's parts;
      // the result the client hands out next for the key is it (a cache passes it on as its own).
      if (payload.sent) return void (operation.kind === 'query' && sentNext.add(operation.key));
      const tag = tagOf(operation);
      const entry = tag && !cleared.has(tag.id) ? byId.get(tag.id) : undefined;
      if (!entry) return;
      let byPartId = inParts.get(entry);
      if (!byPartId) {
        // A response in one piece says nothing of parts.
        if (!payload.hasNext) return;
        inParts.set(entry, (byPartId = new Map()));
        (entry.parts ??= []);
        seen.partLine(entry, 'first part');
      }
      for (const announced of payload.pending ?? []) {
        const part: RequestPart = { label: announced.label ?? '', path: announced.path };
        byPartId.set(announced.id, part);
        entry.parts!.push(part);
      }
      for (const each of payload.incremental ?? []) {
        // graphql-js 17 says a part is done in `completed` (below); the older format brings each part whole.
        if (each.id !== undefined) continue;
        const part: RequestPart = { label: each.label ?? '', path: each.path ?? [], outcome: each.data == null && each.errors?.length ? 'failed' : 'arrived' };
        entry.parts!.push(part);
        seen.partLine(entry, partName(part));
      }
      for (const done of payload.completed ?? []) {
        const part = byPartId.get(done.id);
        if (!part || part.outcome) continue;
        part.outcome = done.errors?.length ? 'failed' : 'arrived';
        seen.partLine(entry, partName(part));
      }
      if (payload.hasNext === false) seen.partLine(entry, 'complete');
      // The stream ended after a payload that said more comes (a connection cut).
      if (payload.ended) {
        const missing = entry.parts!.filter((part) => !part.outcome).map(partName);
        seen.partLine(entry, `ended${missing.length ? ` without ${missing.join(', ')}` : ''}`);
      }
    },
    skipped(mutation, operation, variables, rule) {
      const entry = mutation === undefined ? undefined : byId.get(mutation);
      if (entry) (entry.skipped ??= []).push({ operation, variables, rule });
    },
    result(result) {
      const server = isSentByServer(result) || (result.operation.kind === 'query' && sentNext.delete(result.operation.key));
      const tag = tagOf(result.operation);
      // A `cache-and-network` operation's answer from the cache comes stale: the cache asks the
      // network again, as an entry of its own (reason `stale`). Other stale answers repeat one: a
      // stale hit of Graphcache (a re-ask after a mutation) goes on to the network under its own entry.
      const cached = result.stale && result.operation.context.requestPolicy === 'cache-and-network';
      if (!tag || (result.stale && !cached) || cleared.has(tag.id)) return;
      const outcome = cached ? 'cache' : outcomeOf(result, server);
      const patches = keptPatches(result.operation);
      if (patches !== undefined) kept.set(tag.id, patches);
      const entry = byId.get(tag.id);
      const key = result.operation.kind === 'query' ? result.operation.key : undefined;
      const network = key !== undefined && fromNetwork(result, server);
      /** The cache's earlier asks of the key that heard nothing: the answer passing now took their place. */
      const replaced = (before: number, detail: string) => {
        for (const earlier of byId.values()) {
          if (earlier.id >= before || earlier.outcome || !reasked.has(earlier) || keyOf.get(earlier) !== key) continue;
          earlier.outcome = 'cache';
          (earlier as { detail?: string }).detail = `${earlier.detail ? `${earlier.detail}, ` : ''}${detail}`;
          if (print) seen.settle(earlier);
        }
      };
      // Graphcache hands a network answer to the newest operation of its key: here a read of
      // the cache (`cache-only`) that passed after a request went out. That request is the one
      // the network answered (the read keeps its own outcome). Each reader of the key sees the
      // answer pass: it is given once.
      if (network && result.operation.context.requestPolicy === 'cache-only' && !handed.has(result.data ?? result.error!)) {
        handed.add(result.data ?? result.error!);
        const sent = seen.waitingFor(key, entry?.id ?? seen.next + 1);
        if (sent) {
          sent.outcome = result.data == null ? 'failed' : 'network';
          if (print) seen.settle(sent);
          replaced(entry?.id ?? seen.next + 1, `answered by #${sent.id}'s request`);
          return;
        }
      }
      // A call site's look at the cache ahead of its hook's own read: no entry (see `peeking`).
      if (isPeek(result.operation)) return;
      // An answer that still comes for an operation urql let go of (it carries that operation)
      // makes it a request after all.
      if (!entry) {
        if (!early.has(tag.id)) {
          early.set(tag.id, outcome);
          if (server) earlyFromServer.add(tag.id);
        }
      } else if (!entry.outcome || entry.outcome === 'cancelled') {
        // The cache's own ask of a key whose request was on its way (see `RequestTag.reasked`):
        // that request is the one the network answered; this one got what the cache wrote.
        const sent = outcome === 'network' && tag.reasked ? seen.waitingFor(key!, entry.id) : undefined;
        if (key !== undefined && (network || tag.reasked)) replaced(entry.id, tag.reasked && !sent ? `answered as #${entry.id}` : `answered by #${(sent ?? entry).id}'s request`);
        if (sent) {
          sent.outcome = 'network';
          entry.outcome = 'cache';
          (entry as { detail?: string }).detail = `${entry.detail ? `${entry.detail}, ` : ''}answered by #${sent.id}'s request`;
          if (print) seen.settle(sent);
        } else if (server) {
          // What a server's render sent reached an operation that went out: its own answer settles it.
          if (wentOut.has(entry)) return;
          entry.outcome = outcome;
          (entry as { detail?: string }).detail = `${entry.detail ? `${entry.detail}, ` : ''}sent by the server's render`;
        } else {
          // Where tactiql sees what the cache forwards, an operation it never saw go out was answered by the cache.
          entry.outcome = outcome === 'network' && key !== undefined && seesForwards(client) && !wentOut.has(entry) ? 'cache' : outcome;
        }
        if (print) seen.settle(entry);
      }
    },
    // Seen as the ask passes, before the log heard of it (tactiql looks first): its entry is there a microtask later.
    loop(tag) {
      queueMicrotask(() => {
        const entry = byId.get(tag.id) as { outcome?: RequestEntry['outcome']; detail?: string } | undefined;
        if (!entry || entry.outcome) return;
        entry.outcome = 'cancelled';
        entry.detail = `${entry.detail ? `${entry.detail}, ` : ''}the cache sent nothing: not asked, two queries undo each other's data`;
        if (print) seen.settle(entry as RequestEntry);
      });
    },
    // What the cache forwarded, as `afterCacheExchange()` saw it: a request. An operation sent
    // again under a tag whose entry was answered already (a hook that subscribes again after a
    // mutation emptied the cache) is a request of its own: an entry of its own.
    forwarded(operation) {
      const tag = tagOf(operation);
      if (!tag || cleared.has(tag.id)) return;
      const entry = seen.latest(tag.id);
      if (!entry) return void out.add(tag.id);
      if (entry.outcome === undefined || entry.outcome === 'cancelled') return void wentOut.add(entry);
      const again = seen.add(operation, tag, 'sent again');
      wentOut.add(again);
      repeated.set(tag.id, again);
    },
    // A network answer below the cache, with the operation of its own request: Graphcache hands
    // it out under the latest operation of the key, which may be a read of the cache.
    answered(result) {
      // What a server's render sent passes below the cache too: no request. A cache may hand it
      // out under an operation of its own: the next result of the key the client gives is it.
      if (isSentByServer(result)) return void (result.operation.kind === 'query' && sentNext.add(result.operation.key));
      const tag = tagOf(result.operation);
      const entry = tag && !cleared.has(tag.id) ? seen.latest(tag.id) : undefined;
      if (!entry || !wentOut.has(entry)) return;
      // Once the answer came out of the cache (`result`, which tells the cache's own asks apart):
      // an entry it gave to another operation's reader is still this request's.
      queueMicrotask(() => {
        if (entry.outcome !== undefined && entry.outcome !== 'cache' && entry.outcome !== 'cancelled') return;
        const writable = entry as { outcome?: RequestEntry['outcome']; detail?: string };
        if (writable.outcome === 'cancelled' && torn.delete(entry)) writable.detail = `${entry.detail ? `${entry.detail}, ` : ''}answered after urql let go of its key: read by nothing`;
        writable.outcome = result.data == null ? 'failed' : 'network';
        if (print) seen.settle(entry);
      });
    },
    // Logged as the cache's before it was known to be a mutation's (Graphcache asks while it writes the result).
    attributed(tag) {
      const entry = byId.get(tag.id) as { -readonly [K in keyof RequestEntry]: RequestEntry[K] } | undefined;
      if (!entry) return;
      entry.reason = tag.reason;
      entry.cause = tag.cause;
      if (tag.detail) entry.detail = seen.named(tag.detail);
      const after = tag.after === undefined ? undefined : byId.get(tag.after)?.id;
      if (after !== undefined) entry.after = after;
    },
  };
}

/** An operation the client sends to its exchanges: a new entry, or the end of the entries of its key (a teardown). */
function onOperation(seen: Seen, operation: Operation): void {
  const { print, byId, cleared, early, earlyFromServer, keyOf, torn, reasked, asking, out, wentOut } = seen;
  const tag = tagOf(operation);
  // A call site's look at the cache ahead of its hook's own read is no request (see `peeking`).
  if (!tag || cleared.has(tag.id) || isPeek(operation)) return;
  if (operation.kind === 'teardown') {
    const entry = byId.get(tag.id);
    if (entry && !entry.outcome) {
      entry.outcome = 'cancelled';
      torn.add(entry);
    }
    // urql's teardown of a key ends every request of it, also one that went out under another
    // operation (the cache's own ask): urql's fetchExchange aborts each fetch of the key, and
    // the client hands no answer of it on. One whose answer comes all the same (an exchange that
    // goes on after a teardown) is a request after all once it comes (see `answered`).
    for (const [other, key] of keyOf) {
      if (key !== operation.key || other.outcome) continue;
      (other as { outcome?: RequestEntry['outcome'] }).outcome = 'cancelled';
      torn.add(other);
      if (print) seen.settle(other);
    }
    return;
  }
  if (byId.has(tag.id)) return;
  const entry = seen.add(operation, tag);
  if (out.delete(tag.id)) wentOut.add(entry);
  const answered = early.get(tag.id);
  if (answered) {
    entry.outcome = answered;
    early.delete(tag.id);
    if (earlyFromServer.delete(tag.id)) (entry as { detail?: string }).detail = `${entry.detail ? `${entry.detail}, ` : ''}sent by the server's render`;
  }
  byId.set(tag.id, entry);
  if (operation.kind === 'query') keyOf.set(entry, operation.key);
  if (tag.reasked) reasked.add(entry);
  // tactiql asks for what the cache dropped (see reasons.ts, `dropped`): that ask of the cache sent nothing.
  const dropped = tag.cause?.name === 'dropped' && tag.after !== undefined ? byId.get(tag.after) : undefined;
  if (dropped && !dropped.outcome) {
    const writable = dropped as { outcome?: RequestEntry['outcome']; detail?: string };
    writable.outcome = 'cancelled';
    writable.detail = `${dropped.detail ? `${dropped.detail}, ` : ''}the cache sent nothing: asked as #${entry.id}`;
    if (print) seen.settle(dropped);
  }
  if (operation.context.requestPolicy === 'network-only' && !tag.reasked) asking.add(entry);
}

/**
 * Every operation tactiql starts on the client from now on, why (`reason`, `cause`), and
 * what answered it (`outcome`): hooks, feeds, live queries, `api.*`, and what urql's
 * cache asks again by itself. Given `print` (`console.log`), it prints one line per entry
 * instead of keeping them, once its reason can no longer change (a microtask after the
 * operation, or at its answer), in the order of the ids: the printed lines are the kept
 * log's. Development and tests: it keeps variables.
 */
export function requestLog(client: Client, print?: (line: string) => void): RequestLog {
  const seen = new Seen(client, print);
  const { log, byId, cleared, early, earlyFromServer, kept, unprinted, partLines, wentOut } = seen;
  const stopListening = listen(client, heard(seen));
  const subscription = subscribe((operation: Operation) => onOperation(seen, operation))(client.operations$);
  // An answer older than one shown already was dropped before any cache stored it (see ledger.ts).
  const stopSuperseded = onSuperseded(client, (operation) => {
    const tag = tagOf(operation);
    const entry = tag && !cleared.has(tag.id) ? (byId.get(tag.id) as { outcome?: RequestEntry['outcome']; detail?: string } | undefined) : undefined;
    if (!entry) return;
    // An entry the cache answered (what a server's render sent, its rest coming after a newer answer)
    // was no request of this tab: it stays `cache`, and says its rest was dropped (once, a response in parts too).
    if (entry.outcome === 'cache') {
      const dropped = 'its rest came after a request sent later: not shown';
      if (!entry.detail?.includes(dropped)) entry.detail = `${entry.detail ? `${entry.detail}, ` : ''}${dropped}`;
      return;
    }
    entry.outcome = 'superseded';
    entry.detail = `${entry.detail ? `${entry.detail}, ` : ''}answered after a request sent later: not shown`;
    if (print) seen.settle(entry as RequestEntry);
  });
  Object.defineProperties(log, {
    clear: { value: () => {
      // The ids start again: a step of a test reads `after 1` for the first entry after it.
      seen.next = 0;
      log.splice(0);
      unprinted.splice(0);
      for (const id of byId.keys()) cleared.add(id);
      byId.clear();
      early.clear();
      earlyFromServer.clear();
      kept.clear();
      partLines.splice(0);
    } },
    stop: { value: () => {
      subscription.unsubscribe();
      stopListening();
      stopSuperseded();
      // What was seen is printed as it is now.
      for (const each of unprinted) each.ready = true;
      if (print) seen.printReady();
    } },
    // Where tactiql sees what the cache forwards, an entry without an outcome went to the network only when it saw it go.
    // A subscription goes to the server once sent (no cache answers one), with or without an event yet.
    sent: { get: () => log.filter((entry) => entry.kind === 'subscription' ? entry.outcome !== 'cache'
      : entry.outcome !== 'cache' && entry.outcome !== 'cancelled' && (entry.outcome !== undefined || wentOut.has(entry) || !seesForwards(client))).map(lineOf) },
    parts: { get: () => [...partLines] },
    lines: { get: () => {
      const keptOf = new Map<RequestEntry, number>();
      for (const [id, patches] of kept) if (byId.has(id)) keptOf.set(byId.get(id)!, patches);
      const outcome = (entry: RequestEntry) => {
        const patches = entry.outcome === 'cache' ? keptOf.get(entry) : undefined;
        return patches === undefined ? entry.outcome : `cache: kept${patches ? `, ${patches} patch${patches === 1 ? '' : 'es'}` : ''}`;
      };
      return log.map((entry) => entry.outcome === 'cache' || entry.outcome === 'cancelled' || entry.outcome === 'superseded' ? `${lineOf(entry)} [${outcome(entry)}]` : lineOf(entry));
    } },
  });
  return log;
}
