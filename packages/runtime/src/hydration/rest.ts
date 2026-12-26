/**
 * In the browser: the rest of the first parts a server sent, which arrives in a later script, handed
 * to the operations those parts answered.
 */
import { type Client, getOperationName, makeOperation, type Operation, type OperationResult } from '@urql/core';
import { pipe, subscribe } from 'wonka';
import { markRestComing } from '../reasons.ts';
import { letGo } from '../ledger.ts';
import { type Hydration, type HydrationPayload, hydrations, onServer, resultOf, type SentResult } from '../hydration.ts';
import { enter, hand, hasAlready, holdsNewer, restore, sameResponse } from './restore.ts';
import { takeStreamed } from './streamed.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * The rest `<Hydrate>` passed with first parts (see `restOfHydration`), in the browser and in
 * the server's HTML pass: once it is in, it is restored as a payload of the same server request,
 * and each operation a first part answered gets it (see `restParts`). Followed once per client.
 */
export function followRest(client: Client, rest: Promise<Record<string, SentResult>>, payload: Pick<HydrationPayload, 'sentAt' | 'request' | 'session'>, tab?: string): void {
  const hydration = hydrations.get(client);
  if (!hydration) return;
  let mine = followed.get(hydration);
  if (!mine) followed.set(hydration, (mine = new WeakSet()));
  if (mine.has(rest)) return;
  mine.add(rest);
  hydration.rests.add(rest);
  void rest.then(
    (results) => {
      hydration.rests.delete(rest);
      // A server's render read the first part once and let go of it: nothing reads the operation
      // now. It is read here until its response ended, so the first part's objects get the
      // parts and its <Later>s render them (see parts.ts).
      const unread = onServer() ? [...hydration.partial.values()].filter((operation) => String(operation.key) in results && !hydration.running.has(operation.key)) : [];
      restore(client, { ...payload, results }, undefined, tab, true);
      restParts(hydration);
      for (const operation of unread) readRest(client, operation);
    },
    () => hydration.rests.delete(rest),
  );
}
/** The rests each client followed: a client that replaces another of the session (a new token) gets them too. */
const followed = new WeakMap<Hydration, WeakSet<object>>();

/**
 * Reads what a `<Hydrate>`'s rest restored for an operation nothing reads, until its response
 * ended: past the cache, which holds its first part, to this client's exchange, which hands it out.
 */
function readRest(client: Client, operation: Operation): void {
  // The result may come at once, before the subscription is returned.
  let ended = false;
  let read: { unsubscribe(): void } | undefined;
  read = pipe(
    client.executeRequestOperation(makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' })),
    subscribe((result: OperationResult) => {
      if (result.hasNext || result.stale) return;
      ended = true;
      read?.unsubscribe();
    }),
  );
  if (ended) read.unsubscribe();
}

/**
 * The browser's clients that hold first parts a server sent (`stream: true`): the rest arrives in a later script of the page's HTML
 * (see `streamedList`), and is handed to the operation as the network's next payload would be.
 */
export const awaiting = new Set<WeakRef<Hydration>>();
/** Each client's entry in `awaiting`: held weakly, a client that is gone takes nothing. */
const refs = new WeakMap<Hydration, WeakRef<Hydration>>();
function refOf(hydration: Hydration): WeakRef<Hydration> {
  let ref = refs.get(hydration);
  if (!ref) refs.set(hydration, (ref = new WeakRef(hydration)));
  return ref;
}

/**
 * In the browser, a first part a server sent answered `operation`: the rest of its response
 * comes in a script of the HTML the part is rendered in, before that HTML. Once the document
 * is loaded nothing more comes: a server whose renderer waited for the whole page
 * (`renderToString`) sent none. That is said in development, with the fix, and the network
 * is asked, so no `<Later>` stays pending.
 */
/** The client of each hydration's state (see `createClient`). */
export const clientsOf = new WeakMap<Hydration, Client>();

/** A first part whose rest is on its way, or no longer (see `restComing` in reasons.ts). */
function restAwaited(hydration: Hydration, operation: Operation | undefined, key: number): void {
  if (operation) hydration.partial.set(key, operation);
  else hydration.partial.delete(key);
  const client = clientsOf.get(hydration);
  if (client) markRestComing(client, key, !!operation);
}

export function awaitRest(hydration: Hydration, client: Client, operation: Operation): void {
  restAwaited(hydration, operation, operation.key);
  // On a server only a `<Hydrate>`'s rest brings it (see `followRest`).
  if (onServer()) return;
  awaiting.add(refOf(hydration));
  const document = (globalThis as { document?: { readyState?: string } }).document;
  const window = (globalThis as { window?: { addEventListener?: (type: string, listener: () => void, options: object) => void } }).window;
  const loaded = () => {
    // A `<Hydrate>`'s rest still on its way brings it (a navigation's payload streams after the page loaded).
    if (hydration.rests.size) return void Promise.allSettled([...hydration.rests]).then(loaded);
    restParts(hydration);
    const current = hydration.partial.get(operation.key);
    // A reader that came back took the wait over (see `stillComing`): its own listener asks.
    if (current !== operation) return;
    restAwaited(hydration, undefined, operation.key);
    if (!hydration.partial.size) awaiting.delete(refOf(hydration));
    // The network answered it complete since (a refetch, a poll in the window): its readers show
    // the part, nothing is pending, and nothing is asked or said.
    if (hydration.completed.has(operation.key)) return;
    // Nothing reads it (its page is gone): nothing shows the first part, and nothing is asked.
    // No rest is coming for it now: a reader that shows it again asks (see parts.ts `partsMissing`).
    if (!hydration.running.has(operation.key)) return;
    if (process.env.NODE_ENV !== 'production') {
      console.error(
        `tactiql: the server sent the first part of ${getOperationName(operation.query) ?? 'a query'} (its api has stream: true), and the page ` +
          'loaded without the rest: its renderer does not stream (renderToString waits for nothing). Render with a renderer that ' +
          'streams (renderToPipeableStream, renderToReadableStream; Next.js does), or remove stream: true from that connect() so the ' +
          'server waits for the complete result. The browser asks for the query now.',
      );
    }
    // One request, read here until the response ended: its call site may not read it yet (React
    // commits the hydration after this), and urql drops a re-ask of a query nobody reads. urql
    // holds the key of a result that says more comes, and drops any ask of it: it lets go of it
    // first (see `letGo`); the reader's start sends the ask (`network-only`), and nothing else does.
    const ask = makeOperation('query', operation, { ...operation.context, requestPolicy: 'network-only' });
    letGo(client, operation);
    const asked = pipe(
      client.executeRequestOperation(ask),
      subscribe((result: OperationResult) => {
        if (!result.hasNext && !result.stale) asked.unsubscribe();
      }),
    );
  };
  if (document?.readyState === 'complete' || !window?.addEventListener) queueMicrotask(loaded);
  else window.addEventListener('load', loaded, { once: true });
}

/**
 * Hands each operation a first part answered what the page streamed since of the rest of its
 * response (see `awaitRest`); one that nothing reads now gets it in its cache, for its next read,
 * unless the tab holds newer for it (a server keeps it for `readRest`).
 */
export function restParts(hydration: Hydration): void {
  for (const [key, operation] of hydration.partial) {
    let restored = hydration.restored.get(key);
    if (restored && hasAlready(hydration, key, restored)) {
      hydration.restored.delete(key);
      restored = undefined;
    }
    // The next numbers of the response the readers hold (or of a newer one restored since).
    const next = takeStreamed(hydration, key, restored ?? hydration.delivered.get(key)) ?? restored;
    if (!next) continue;
    hydration.restored.delete(key);
    // Nothing reads the key, and the tab holds something newer (an answer since, a write of its
    // own, see `holdsNewer`): the rest is not kept, as `take` takes no older script, and the key
    // awaits nothing more. A reader that mounts asks, if what its cache has lacks the part. A
    // reader that reads it gets it (its `<Later>` waits for the part): what is newer reaches it
    // as for any answer. A server keeps it for `readRest`.
    if (!onServer() && (!hydration.running.has(key) || !hydration.push) && holdsNewer(hydration, key, next)) {
      restAwaited(hydration, undefined, key);
      continue;
    }
    if (!next.result.hasNext) restAwaited(hydration, undefined, key);
    if (!hydration.running.has(key) || !hydration.push) {
      hydration.restored.set(key, next);
      // Nothing reads it now: a render read it and let go (urql reads during a render, and again
      // once it committed). Its cache holds the first part, which that read is answered with: the
      // rest goes there too, as `restore` hands what nothing runs. A server keeps it for `readRest`.
      if (!onServer()) hand(hydration, key);
    } else {
      enter(hydration, operation, next, !sameResponse(hydration.delivered.get(key), next));
      hydration.push(resultOf(operation, next.result, 'miss'));
    }
  }
  if (!hydration.partial.size) awaiting.delete(refOf(hydration));
}
