/**
 * `connect(signal)` with signals: an api whose client is the signal's value now, and calls and
 * subscriptions on their way that end when the client changes.
 */
import { effect, type ReadonlySignal, untracked } from '@preact/signals-core';
import type { Client } from '@urql/core';
import { type Api, connect as connectCore, type FetchOptions, isDefinition, isFeedDefinition, registerSession, type Watching, type WatchState } from '../client.ts';
import { because } from '../reasons.ts';
import { followClient, live, liveArgs } from './live.ts';
import { liveFeed } from './feeds.ts';
import type { SignalsApi } from '../signals.ts';

/** What `connect(signal)` returns: the api of the client the signal holds now, which follows it. */
export interface SessionApi extends Omit<SignalsApi, 'client'> {
  /** The client now; `null` while the signal holds none (signed out). Read in an effect, it is followed. */
  readonly client: Client | null;
}

const sessions = new WeakMap<object, SessionApi>();

/** What a call that needs a client rejects with while the signal holds none. */
function noClient(what: string): Error {
  return new Error(
    `tactiql: ${what} needs a client, and the signal connect() was given holds null (signed out). It is not kept for the next ` +
      'client: call it once there is one (after sign-in), or check api.client first.',
  );
}

/** What a call on its way when the client changed rejects with: its answer belongs to the last session. */
function switched(): DOMException {
  return new DOMException(
    'tactiql: the client changed (sign-in, sign-out or another account) while this was on its way: its answer belongs to the ' +
      'last session and reaches nothing.',
    'AbortError',
  );
}

/**
 * Runs `start` with a signal that aborts when `signal` does or when the client changes, so
 * that a call on its way at a switch rejects as an aborted call does and lets go of its request.
 */
function untilSwitch<T>(clients: ReadonlySignal<Client | null>, client: Client, signal: AbortSignal | undefined, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const fromCaller = () => controller.abort(signal!.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener('abort', fromCaller, { once: true });
  const stop = followClient(clients, client, () => controller.abort(switched()));
  return start(controller.signal).finally(() => {
    stop();
    signal?.removeEventListener('abort', fromCaller);
  });
}

/** `options` with `signal` in place of the caller's. */
const withSignal = <O extends { signal?: AbortSignal | undefined } | undefined>(options: O, signal: AbortSignal) => ({ ...options, signal });

/**
 * `connect(signal)`: an api whose client is the signal's value now. The same signal gives the same object.
 *
 * - `live` and `watch` follow the client: at a switch they show nothing of the last client
 *   (no data, no error, no optimistic value, not with `keepPrevious`), in the same batch;
 *   loading when there is a client, not loading for `null` (nothing is sent).
 * - `fetch`, `query`, `preload`, mutations and subscriptions use the client current when
 *   called. With `null`, `preload` resolves without sending and the others reject (nothing
 *   is kept for the next client). `fetch` and `query` on their way at a switch reject as for
 *   an aborted `signal`, and a subscription ends with that error (its stream closed at the
 *   switch, what it buffered dropped). A mutation on its way
 *   settles on its client, with its refetches and optimistic values (which nothing shows any
 *   more): code after `await` may run in the next session.
 */
export function sessionApi(clients: ReadonlySignal<Client | null>): SessionApi {
  const known = sessions.get(clients);
  if (known) return known;
  registerSession(clients);
  /** The api of the client now, or what to reject with. */
  const current = (what: string): Api | Error => {
    const client = clients.peek();
    return client ? connectCore(client) : noClient(what);
  };
  const api: SessionApi = {
    get client() {
      return clients.value;
    },
    live: ((definition: unknown, ...rest: unknown[]) => {
      const [compiled, arg, options] = liveArgs(definition, rest);
      return isFeedDefinition(compiled) ? liveFeed(clients, compiled, arg, options) : live(clients, compiled, arg, options);
    }) as SignalsApi['live'],
    preload: (definition, ...rest) => {
      const client = clients.peek();
      // A route loader must not throw: with no client there is nothing to preload.
      return client ? connectCore(client).preload(definition, ...rest) : Promise.resolve();
    },
    fetch: (definition, ...rest) => {
      const core = current('api.fetch()');
      if (core instanceof Error) return Promise.reject(core);
      const arity = isDefinition(definition) && definition.arity;
      const options = (arity ? rest[1] : rest[0]) as FetchOptions | undefined;
      return untilSwitch(clients, core.client, options?.signal, (signal) =>
        core.fetch(definition, ...(arity ? [rest[0], withSignal(options, signal)] : [withSignal(options, signal)])));
    },
    pages: (definition, ...rest) => {
      // The pages of the client current at the call, all of them (as api.fetch() finishes on the client it started on).
      const core = current('api.pages()');
      if (core instanceof Error) {
        return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(core) }) };
      }
      return core.pages(definition, ...rest);
    },
    query: (artifact, variables, read, options) => {
      const core = current('api.query()');
      if (core instanceof Error) return Promise.reject(core);
      return untilSwitch(clients, core.client, options?.signal, (signal) => core.query(artifact, variables, read, withSignal(options, signal)));
    },
    watch: (definition, ...rest) => {
      if (!isDefinition(definition)) throw new Error('tactiql: watch() takes a definition, export const name = defineQuery((query, arg) => ...), and was given something else.');
      let arg = definition.arity ? rest[0] : undefined;
      const listener = (definition.arity ? rest[1] : rest[0]) as (state: WatchState<unknown>) => void;
      if (typeof listener !== 'function') throw new Error('tactiql: watch() takes a listener function after the definition and its argument.');
      let inner: Watching | undefined;
      let first = true;
      let stopped = false;
      // Each client (and none) in turn: the listener hears the new one start, never the last one's data.
      const stop = effect(() => {
        const client = clients.value;
        untracked(() => {
          inner?.();
          inner = undefined;
          const followed = !first;
          first = false;
          if (!client) return listener({ data: undefined, loading: false, error: undefined });
          const startedWith = arg;
          const start = () => connectCore(client).watch(definition, ...(definition.arity ? [startedWith, listener] : [listener]));
          const watching = followed ? because({ reason: 'client', cause: { name: definition.artifact.name } }, start) : start();
          // The core watch calls the listener before it returns: a `stop()` or `update()` made
          // there (hearing the switch) is for the watch that just started.
          if (stopped) return watching();
          inner = watching;
          if (arg !== startedWith) watching.update(arg);
        });
      });
      return Object.assign(() => {
        stopped = true;
        stop();
        inner?.();
        inner = undefined;
      }, {
        update(next: unknown) {
          arg = next;
          inner?.update(next);
        },
      });
    },
    accept: (result, options) => {
      // Nothing is on screen without a client.
      const client = clients.peek();
      if (client) connectCore(client).accept(result, options);
    },
    setDirectives: (values) => {
      // The client now: one made later (another account) gets the values it is made with.
      const client = clients.peek();
      if (!client) throw noClient('api.setDirectives()');
      connectCore(client).setDirectives(values);
    },
    mutation: ((...args: Parameters<Api['mutation']>) => {
      const core = current('A mutation');
      return core instanceof Error ? Promise.reject(core) : core.mutation(...args);
    }) as Api['mutation'],
    subscription: ((...args: Parameters<Api['subscription']>) => {
      const client = clients.peek();
      if (!client) return failing(noClient('A subscription'));
      return untilSwitchStream(clients, client, connectCore(client).subscription(...args));
    }) as Api['subscription'],
  };
  sessions.set(clients, api);
  return api;
}

/** An async iterable whose first step rejects with `error`. */
function failing(error: Error): AsyncIterable<never> {
  return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(error) }) };
}

/**
 * A subscription's events until the client changes. At the switch its stream is let go of
 * at once (the transport unsubscribed, what it buffered dropped, also when nobody reads),
 * and every read on its way or made after rejects with the `switched` error: nothing of the
 * last session reaches the next one.
 */
function untilSwitchStream<T>(clients: ReadonlySignal<Client | null>, client: Client, events: AsyncIterable<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = events[Symbol.asyncIterator]();
      let over = false;
      /** Reads on their way: they reject at the switch. */
      const waiting = new Set<(error: unknown) => void>();
      const stop = followClient(clients, client, () => {
        over = true;
        void iterator.return?.();
        for (const reject of [...waiting]) reject(switched());
        waiting.clear();
      });
      return {
        next: () => {
          if (over) return Promise.reject(switched());
          return new Promise<IteratorResult<T>>((resolve, reject) => {
            waiting.add(reject);
            iterator.next().then(
              (step) => {
                waiting.delete(reject);
                if (step.done) stop();
                resolve(step);
              },
              (error: unknown) => {
                waiting.delete(reject);
                stop();
                reject(error);
              },
            );
          });
        },
        return: async (value?: unknown) => {
          stop();
          await iterator.return?.();
          return { done: true as const, value: value as T };
        },
      };
    },
  };
}
