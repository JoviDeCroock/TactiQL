/**
 * Preloads: what a preload of a request means for the first render that asks for it, the listeners of
 * a preload that settles, and in development the warning of a render that asks with other variables
 * and the check that a preload or a refetch does not start while a component renders.
 */
import type { Client } from '@urql/core';
import { now } from '../clock.ts';
import type { OperationArtifact } from '../index.ts';
import { isSharedClient } from '../hydration.ts';
import { sentVariables } from '../guard.ts';

declare const process: { env: { NODE_ENV?: string } };

/** Whether a view library is rendering right now; the view bindings register theirs. */
const renderChecks = new Set<() => boolean>();

/** Registers how a view library tells it is rendering, for the development checks of `preload` and `refetch`. */
export function addRenderCheck(check: () => boolean): void {
  renderChecks.add(check);
}

/** Throws in development when called while a component renders: rendering again must not start a request. */
export function notWhileRendering(call: string, instead: string): void {
  if (process.env.NODE_ENV === 'production') return;
  for (const check of renderChecks) {
    if (check()) throw new Error(`tactiql: ${call} was called while rendering. Call it from an event handler or an effect, ${instead}; rendering again must not start a request.`);
  }
}

/** How long a preload stands in for the first request of a render with a network policy. */
const PRELOAD_WINDOW = 30_000;

/**
 * Successful preloads expire in insertion order. Failures are separate because a
 * cache can keep a partial answer until the network replaces it.
 */
export const preloads = new WeakMap<Client, { ready: Map<number, number>; failed: Set<number> }>();

function freshPreload(at: number, time: number): boolean {
  return at <= time && time - at < PRELOAD_WINDOW;
}

/**
 * What a preload of this request means for the first render that asks for it, until one
 * commits: `ready` when it found the result less than 30 seconds ago (a render whose
 * policy, its own or the client's, is `network-only` or `cache-and-network` reads it
 * from the cache instead of requesting it again); `failed` when its result had an error,
 * which the cache may keep (a render requests it again, whatever its policy).
 */
export function preloaded(client: Client, key: number): 'ready' | 'failed' | undefined {
  const entries = preloads.get(client);
  if (!entries) return undefined;
  if (entries.failed.has(key)) return 'failed';
  const at = entries.ready.get(key);
  if (at === undefined) return undefined;
  if (freshPreload(at, now())) return 'ready';
  entries.ready.delete(key);
  return undefined;
}

/** A render that used a preload committed: the next one requests as its policy says. */
export function consumePreload(client: Client, key: number): void {
  const entries = preloads.get(client);
  entries?.ready.delete(key);
  entries?.failed.delete(key);
  const byName = unusedPreloads.get(client);
  for (const [name, preload] of byName ?? []) if (preload.key === key) byName!.delete(name);
}

/** How soon after a preload a render of the same definition with other variables is taken for one that meant to use it. */
const MISMATCH_WINDOW = 5_000;

/**
 * In development, the latest preload of each operation on each client that no render has
 * used yet, by operation name: a render of the same definition with other variables soon
 * after is told it sends a second request (see `warnPreloadMismatch`).
 */
const unusedPreloads = new WeakMap<Client, Map<string, { key: number; variables: Record<string, unknown>; at: number }>>();
const warnedMismatches = new Set<string>();

export function rememberPreload(client: Client, artifact: OperationArtifact, key: number, variables: Record<string, unknown>): void {
  // An api made for every request (`shared: true`): one request's preload is no other request's render's to use.
  if (process.env.NODE_ENV === 'production' || isSharedClient(client)) return;
  let byName = unusedPreloads.get(client);
  if (!byName) unusedPreloads.set(client, (byName = new Map()));
  byName.set(artifact.name, { key, variables: sentVariables(variables), at: now() });
}

/**
 * Warns, in development and once per pair of requests, when a render asks for an
 * operation with other variables than a preload of it made moments before and not used
 * since: the argument given to `api.preload()` and to `startQuery()` differ, and the
 * render sends a second request. (Key order and `undefined` members do not count: the
 * request key ignores them.) It names the variables that differ, not their values: a value
 * may be a visitor's token, and a server's console is its logs.
 */
export function warnPreloadMismatch(client: Client, artifact: OperationArtifact, key: number, variables: Record<string, unknown>): void {
  if (process.env.NODE_ENV === 'production') return;
  const preload = unusedPreloads.get(client)?.get(artifact.name);
  if (!preload || preload.key === key || now() - preload.at > MISMATCH_WINDOW) return;
  const pair = `${artifact.name}:${preload.key}:${key}`;
  if (warnedMismatches.has(pair)) return;
  warnedMismatches.add(pair);
  const sent = sentVariables(variables);
  const differ = [...new Set([...Object.keys(sent), ...Object.keys(preload.variables)])]
    .filter((name) => JSON.stringify(sent[name]) !== JSON.stringify(preload.variables[name]))
    .map((name) => `$${name}`);
  const names = differ.length < 2 ? differ.join('') : `${differ.slice(0, -1).join(', ')} and ${differ.at(-1)}`;
  console.warn(
    `tactiql: ${artifact.name} renders with another value of ${names || 'its variables'} than a preload of it ${now() - preload.at} ms before ` +
      'that nothing has used: this render sends a second request. Give api.preload() and ' +
      'startQuery() the same argument (in a router, compute it once, from the route, for both).',
  );
}

export function recordPreload(client: Client, key: number, outcome: number | 'failed'): void {
  let entries = preloads.get(client);
  if (!entries) preloads.set(client, (entries = { ready: new Map(), failed: new Set() }));
  // A hover may never lead to a mount. Drop expired keys as new ones arrive,
  // without a timer per hover. A refreshed key goes to the back of the map.
  entries.ready.delete(key);
  if (outcome === 'failed') entries.failed.add(key);
  else {
    entries.failed.delete(key);
    for (const [old, at] of entries.ready) {
      if (freshPreload(at, outcome)) break;
      entries.ready.delete(old);
    }
    entries.ready.set(key, outcome);
  }
  for (const listener of preloadListeners) listener(client, key);
}

/** Told when a preload finds its result or fails: live queries nobody observes read the cache again (see `signals.ts`). */
const preloadListeners = new Set<(client: Client, key: number) => void>();

/** Calls `listener` whenever a preload settles; returns what stops that. */
export function onPreload(listener: (client: Client, key: number) => void): () => void {
  preloadListeners.add(listener);
  return () => void preloadListeners.delete(listener);
}
