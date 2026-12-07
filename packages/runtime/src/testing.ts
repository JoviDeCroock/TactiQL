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
import { isProbe, liveMocks, mockReads } from './guard.ts';
import { mockClient as $mockClient, networkError } from './mock-client.ts';
import type { MockClientOptions, MockFixture, SchemaTable } from './mock-client.ts';
import type { Live } from './signals.ts';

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
let restoring = false;

/**
 * Puts data in a live query of `api.live()` for a test, without a client:
 * `mockLive(current, mock<Todo>({ text: 'Write tests' }))`. Its `data`, `loading` and `error`
 * show what is given (`loading` false unless given) and nothing is requested until it is
 * undone. Undone by the function it returns, by `restoreLive()`, and after each test where
 * the test runner has a global `afterEach` (Vitest with `globals: true`, Jest); with Vitest's
 * imported `afterEach`, call `afterEach(restoreLive)` once in the test file.
 * `nogql print --fixture <Component>` prints the call for each live query a component reads.
 */
export function mockLive<T>(live: Live<T>, data: T | undefined, state: MockLiveState = {}): () => void {
  const set = liveMocks.get(live);
  if (!set) throw new Error('nogql: mockLive() takes what api.live() returns.');
  set({ data, loading: state.loading ?? false, error: state.error });
  mockedLives.add(live);
  const hook = (globalThis as { afterEach?: (fn: () => void) => void }).afterEach;
  if (!restoring && typeof hook === 'function') {
    restoring = true;
    hook(restoreLive);
  }
  return () => {
    if (!mockedLives.delete(live)) return;
    set(undefined);
  };
}

/** Undoes every `mockLive()`: the live queries show what their client answers again. */
export function restoreLive(): void {
  for (const live of [...mockedLives]) {
    mockedLives.delete(live);
    liveMocks.get(live)?.(undefined);
  }
}

export { networkError };
export type { Answer, Answered, MockClientOptions, MockFixture, SchemaTable, SubscriptionAnswer } from './mock-client.ts';

/** `mockClient` bound to a schema's table, as `graphql.testing.ts` exports it; with `networkError` on it. */
export interface MockClient<F> {
  (fixture: F, options?: MockClientOptions): import('@urql/core').Client;
  /** An error that fails the request as a network error, when a field function of the fixture throws or rejects with it. */
  networkError: typeof networkError;
}

/**
 * Binds `mockClient` to a schema: what the generated `graphql.testing.ts` does,
 * `export const mockClient = bindMockClient<$Fixture>(table)`. A test imports that one.
 */
export function bindMockClient<F extends MockFixture<unknown, unknown, unknown>>(table: SchemaTable): MockClient<F> {
  return Object.assign((fixture: F, options?: MockClientOptions) => $mockClient(table, fixture, options), { networkError });
}

/** The unbound form: `mockClient(table, fixture, options)`. */
export { $mockClient as mockClientOf };
