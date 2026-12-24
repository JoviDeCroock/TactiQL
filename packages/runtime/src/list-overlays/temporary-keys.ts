/**
 * Temporary keys (`temporaryId()`) in a mutation's variables: sent as the server's key once an
 * insert's answer replaced them, or held back until it does.
 */
import type { Client } from '@urql/core';
import { isObject, nameOfDocument, storeOf } from '../optimistic.ts';
import { TEMPORARY_KEY } from '../again.ts';
import { because, currentReason } from '../reasons.ts';
import { watch } from '../views.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * By client: each temporary key an insert's answer replaced, with the server's value of that key field, for the latest
 * `SERVER_KEYS` inserts: a row read before the answer (a closure, a component's state) names the object by its
 * temporary key later. A string cannot be held weakly, so how long one may is a number: a long-lived screen that inserts
 * keeps no more.
 */
const serverKeys = new WeakMap<Client, Map<string, unknown>>();
export const SERVER_KEYS = 256;

export const serverKeysOf = (client: Client): Map<string, unknown> => serverKeys.get(client) ?? serverKeys.set(client, new Map()).get(client)!;

/** How many temporary keys a client sends as the server's (see `serverKeys`). For tests. */
export const serverKeyCount = (client: Client): number => serverKeys.get(client)?.size ?? 0;

/** A copy of `value` with each string `keys` has replaced by its value there, through arrays and plain objects (not a `File`). */
function swapped(value: unknown, keys: ReadonlyMap<string, unknown>): unknown {
  if (typeof value === 'string') return keys.has(value) ? keys.get(value) : value;
  if (!Array.isArray(value) && !(isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)))) return value;
  const out: Record<string, unknown> = Array.isArray(value) ? [...value] as never : { ...value };
  for (const name in out) out[name] = swapped(out[name], keys);
  return out;
}

const holding = new WeakSet<Client>();

/**
 * The client's `mutation` from its first mutation on, in an app that loaded this part (calls.ts), or its first `insert`
 * or `remove`: a mutation tactiql's executor calls (`tactiqlMutation` in its context) whose variables hold a temporary
 * key goes through `held`. A key kept across a reload (`localStorage`, a URL) reaches the check on a fresh client too.
 * The executor calls it before the mutation's own overlay starts: a mutation never waits on its own insert. Wrapped here,
 * in the part an app with inserts loads, as the store wraps the client's other methods: an app without them ships none of it.
 */
export function holdKeys(client: Client): void {
  if (holding.has(client)) return;
  holding.add(client);
  const mutation = client.mutation;
  client.mutation = ((query: Parameters<Client['mutation']>[0], variables: Record<string, unknown>, context?: Record<string, unknown>) =>
    (context?.tactiqlMutation && held(client, (sent) => mutation.call(client, query, sent, context), variables, nameOfDocument(query as never) ?? 'A mutation')) ||
    mutation.call(client, query, variables, context)) as Client['mutation'];
}

/**
 * Sends a mutation (`send`, `name` its operation) whose variables hold a temporary key (`temporaryId()`, at any depth)
 * with the server's key in its place: at once where the insert that made it was answered, else once every such insert
 * is answered. Where one failed, or its answer has no object to take the key from, nothing is sent: what it returns
 * answers with an error that says why, and the call fails as when the server refuses it. Undefined where the variables
 * hold no temporary key: the caller sends them. A temporary key no insert has is sent as it is (development says so).
 *
 * The wait is on the overlays (`watch`, as `startQuery(todo)` of a row an insert shows waits): it ends with the inserts'
 * answers, whatever happens to the component that called. Several waiting on one insert are sent in the order they were called.
 */
function held<T>(client: Client, send: (variables: Record<string, unknown>) => T, variables: Record<string, unknown>, name: string): T | undefined {
  const keys: string[] = (JSON.stringify(variables).match(new RegExp(`"${TEMPORARY_KEY}\\d+"`, 'g')) ?? []).map((key) => JSON.parse(key));
  if (!keys.length) return undefined;
  const store = storeOf(client);
  const known = serverKeysOf(client);
  const waiting = keys.flatMap((key) => {
    const running = known.has(key) ? [] : store.overlays.flatMap((overlay) => {
      const inserted = !overlay.confirmed && overlay.inserts.find((each) => each.entity.includes(JSON.stringify(key)));
      return inserted ? [{ key, overlay, type: inserted.type }] : [];
    });
    if (process.env.NODE_ENV !== 'production' && !known.has(key) && !running.length) {
      console.warn(`tactiql: ${name} is sent with ${key}, a key from temporaryId() of no insert that runs or was answered: the server has no object with that key.`);
    }
    return running;
  });
  const go = () => send(swapped(variables, known) as Record<string, unknown>);
  if (!waiting.length) return go();
  const why = currentReason();
  const wait = new Promise<Error | undefined>((resolve) => {
    const stop = watch(client, {
      shown: () => [],
      loading: () => false,
      reexecute: () => false,
      changed() {
        if (waiting.some(({ overlay }) => !overlay.confirmed && store.overlays.includes(overlay))) return;
        stop();
        const lost = waiting.find(({ key }) => !known.has(key));
        resolve(lost && new Error(
          `tactiql: ${name} was not sent: ${lost.key} is the key of the row ${lost.overlay.name} inserts, which ` +
            (lost.overlay.confirmed ? `answered with no ${lost.type} to take the server's key from.` : 'failed.'),
        ));
      },
    });
  });
  // What the mutation executor listens to: the error, or the result of the mutation sent once the keys are in.
  return { subscribe: (next: (result: unknown) => void) => void wait.then((error) => (error ? next({ error }) : (because(why!, go) as { subscribe(next: unknown): void }).subscribe(next))) } as T;
}
