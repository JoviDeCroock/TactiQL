/**
 * In the browser: a result a server sent restored into the tab's client and handed to its readers as
 * the network's answer, unless the tab has something newer for the key; and whose each payload is.
 */
import type { Client, Operation, OperationResult } from '@urql/core';
import { mayComeInParts, tellPayload } from '../reasons.ts';
import { replacedFor } from '../views.ts';
import { now } from '../clock.ts';
import { type Fetched, type Hydration, type HydrationPayload, hydrations, type Increment, newer, onServer, type Restored, restores, resultOf, type SentRequest, type SentResult } from '../hydration.ts';
import { clientsOf } from './rest.ts';
import { noteRefusedStreamed, takeStreamed } from './streamed.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * When the request a payload is part of started, by this process's clock: counted back from
 * when it arrived by how long the server had been on the request when it sent it. Its first
 * payload to arrive gives it (one that arrives later, a slow chunk of the stream, cannot
 * make the request look newer than that).
 */
export function startOf(hydration: Hydration, request: SentRequest | undefined, sentAt: number, arrived: number, results: Record<string, SentResult | Increment | undefined>): number {
  if (!request) {
    const oldest = Math.min(sentAt, ...Object.values(results).map((result) => result?.at ?? sentAt));
    return arrived - (sentAt - oldest);
  }
  const estimate = arrived - (sentAt - request.startedAt);
  const known = hydration.starts.get(request.id);
  const at = known === undefined ? estimate : Math.min(known, estimate);
  hydration.starts.set(request.id, at);
  return at;
}

/** Whether the tab has something newer for this key than a result a server sent: what it fetched or changed itself, or a newer restored one. */
export function holdsNewer(hydration: Hydration, key: number, fetched: Fetched): boolean {
  if (fetched.at <= hydration.changed) return true;
  const held = hydration.held.get(key);
  if (held) return !newer(fetched, held);
  return fetched.at <= (hydration.latest.get(key) ?? -Infinity);
}

/** The tab's client hands out a restored result: what it holds for the key now. */
function hold(hydration: Hydration, key: number, restored: Restored): void {
  hydration.latest.set(key, restored.at);
  hydration.held.set(key, restored);
  hydration.used.add(key);
}

/** Whether two results a server sent are of one response (see `record`). */
export const sameResponse = (a: Restored | undefined, b: Restored | undefined): boolean =>
  !!a && !!b && a.request === b.request && a.result.r !== undefined && a.result.r === b.result.r;

/** Whether `restored` is of the response the key's readers were handed, and they have it (or more): dropped. */
export const hasAlready = (hydration: Hydration, key: number, restored: Restored): boolean => {
  const delivered = hydration.delivered.get(key);
  return sameResponse(delivered, restored) && !newer(restored, delivered!);
};

/**
 * The result a server sent for this request, once: the next request of the key follows its
 * policy. What the scripts brought of the response its readers hold applies to it; what they
 * have of it already is dropped.
 */
export function take(hydration: Hydration, key: number): Restored | undefined {
  let restored = hydration.restored.get(key);
  hydration.restored.delete(key);
  if (restored && hasAlready(hydration, key, restored)) restored = undefined;
  const delivered = hydration.delivered.get(key);
  const streamed = takeStreamed(hydration, key, restored ?? (delivered?.result.state === 'open' ? delivered : undefined));
  if (!streamed) noteRefusedStreamed(hydration, key);
  if (streamed && !holdsNewer(hydration, key, streamed) && (!restored || newer(streamed, restored))) restored = streamed;
  return restored;
}

/**
 * A result a server sent reaches an operation's readers (`first`: as the first of its response
 * they get; else the next of the response they hold): the record of the response they hold, and
 * the payload it is, told as a fetch tells one from the network (see `tellPayload`), so what
 * follows a response in parts reads one record for both. The caller hands out the result next.
 */
export function enter(hydration: Hydration, operation: Operation, restored: Restored, first: boolean): void {
  const { key } = operation;
  hold(hydration, key, restored);
  hydration.completed.delete(key);
  const { result } = restored;
  if (result.r === undefined) return;
  hydration.delivered.set(key, restored);
  const client = clientsOf.get(hydration);
  if (!client || !mayComeInParts(operation)) return;
  const end = { hasNext: result.state === 'open', ...(result.state === 'ended' ? { ended: true as const } : {}), sent: true as const };
  tellPayload(client, operation, first ? { data: null, ...end } : end);
}

/**
 * Restores what a server sent into a client made here (a client of your own without the
 * exchange cannot take it). `arrived` is when the payload arrived, by this process's clock.
 * What is newer than what components on screen show is handed to them by `flush`, after
 * they rendered (in a layout effect), so the update reaches them as an answer would. `rest`:
 * the payload is a `<Hydrate>`'s rest (see `followRest`), handed out by `restParts`.
 */
export function restore(client: Client, payload: Pick<HydrationPayload, 'results' | 'sentAt' | 'request' | 'session'>, arrived = arrival(payload.results), tab?: string, rest = false): void {
  const hydration = hydrations.get(client);
  if (!hydration) {
    if (Object.keys(payload.results).length) {
      throw new Error(
        'tactiql: <Hydrate> found a urql Provider above it whose client was not made by connect(options): it cannot restore ' +
          'what the server fetched. Make that client with connect({ url, ... }).client, or remove the Provider.',
      );
    }
    return;
  }
  restores();
  if (!ownsPayload(hydration, payload, tab)) return;
  // A component renders again with the same payload: it was restored the first time.
  let done = restoredPayloads.get(client);
  if (!done) restoredPayloads.set(client, (done = new WeakSet()));
  if (done.has(payload.results)) return;
  done.add(payload.results);
  const at = startOf(hydration, payload.request, payload.sentAt, arrived, payload.results);
  for (const [id, result] of Object.entries(payload.results)) {
    const key = Number(id);
    const fetched: Restored = { result, at, request: payload.request?.id, fetchedAt: result.at };
    if (hasAlready(hydration, key, fetched)) continue;
    // The rest of a first part a reader awaits, in the browser: `restParts` hands it to its
    // operation, or drops it when nothing reads the key and the tab holds newer (as for the rest
    // a script of the page brings). Skipped here, the key would await a rest that never comes.
    const awaited = rest && hydration.partial.has(key) && !onServer();
    if (!awaited && holdsNewer(hydration, key, fetched)) continue;
    const known = hydration.restored.get(key);
    if (known && !newer(fetched, known)) continue;
    hydration.restored.set(key, fetched);
    // Newer than the cache's: what a view that left kept of the key is older (see optimistic.ts `Retired`).
    replacedFor(client, key);
    // The rest of a first part: `restParts` hands it to its operation, or keeps it for its reader.
    if (rest && hydration.partial.has(key)) continue;
    if (!hydration.operations.has(key)) continue;
    // The client ran this query before: its cache holds an older result, which a cache-first
    // read would hand out. The newer one replaces it now, unless components show it (they
    // render it after this render, see `flush`); a server never has components to update.
    if (onServer() || !hydration.running.has(key)) hand(hydration, key);
    else hydration.later.add(key);
  }
}

/**
 * Whose each payload is (by its results): the client it was first restored into, the one
 * the page had when it arrived, which the server rendered it for; `null`: nobody's (it first
 * reached a client that became the page's after another one, see `successor`). A payload is
 * the server's answer for that client only: after a switch (signing out, another account)
 * it is not restored into the next client, also when its boundary mounts again with it (the
 * app kept the element, a router shows a route again from what it kept).
 */
const payloadOwners = new WeakMap<object, WeakRef<Hydration> | null>();
/**
 * Whose each server request is (`tab` and id): every payload and script of one render
 * names it, and they are all the client's that took the first of them (or nobody's). A late
 * chunk of the page's stream is the page's first client's, whenever it arrives.
 */
export const requestOwners = new Map<string, WeakRef<Hydration> | null>();
export const requestOf = (tab: string | undefined, request: SentRequest | undefined) => (tab !== undefined && request ? `${tab}\n${request.id}` : undefined);
export const ownerOf = (owner: WeakRef<Hydration> | null): Hydration | undefined => owner?.deref();

/**
 * Whether a payload is this client's. One that names its session (`connect({ session })`)
 * is the client's of that session. Otherwise it is the client's it was first restored into:
 * the first time it is seen, the client of the boundary that renders it, unless that client
 * became the page's after another one. Such a client takes only a payload of a server request
 * it took before: nothing else shows it was rendered for this one (it may be a navigation the
 * last account started), so it is nobody's and the readers ask. Two clients on the page at
 * once (companions, see `nameTab`) each take the payloads of their own boundaries, also of one
 * server request.
 */
export function ownsPayload(hydration: Hydration, payload: Pick<HydrationPayload, 'results' | 'request' | 'session'>, tab?: string): boolean {
  if (onServer()) return true;
  const { results } = payload;
  const request = requestOf(tab, payload.request);
  if (payload.session !== undefined && hydration.session !== undefined) {
    const mine = payload.session === hydration.session;
    if (mine) {
      if (!payloadOwners.has(results)) payloadOwners.set(results, new WeakRef(hydration));
      if (request !== undefined && !ownerOf(requestOwners.get(request) ?? null)) requestOwners.set(request, new WeakRef(hydration));
    } else noteRefused(hydration, 'it names another session (connect({ session }))');
    return mine;
  }
  let owner = payloadOwners.get(results);
  if (owner === undefined) {
    const took = request === undefined ? undefined : requestOwners.get(request);
    owner = !hydration.successor ? new WeakRef(hydration) : took !== undefined && ownerOf(took) === hydration ? took : null;
    if (request !== undefined && took === undefined) requestOwners.set(request, owner);
  }
  payloadOwners.set(results, owner);
  if (ownerOf(owner) === hydration) return true;
  if (owner === null && hydration.successor && Object.keys(results).length) {
    noteRefused(hydration, 'it first arrived after the page\'s client changed (another account, a sign-out: another client of the tab was the page\'s before), and nothing shows it was rendered for this client');
  }
  return false;
}

/**
 * Development, once per client: a payload (or a script of the HTML pass) was not restored
 * into it, and why. Its readers ask the client instead.
 */
export function noteRefused(hydration: Hydration, why: string): void {
  if (process.env.NODE_ENV === 'production' || hydration.noted) return;
  hydration.noted = true;
  // Once per tab: each client a tab gets after the next switch would say it again.
  const tabs = [...hydration.tabs];
  if (tabs.length && tabs.every((tab) => notedTabs.has(tab))) return;
  for (const tab of tabs) notedTabs.add(tab);
  // Named on both sides: another session's payload is refused on purpose (a switch); nothing to write.
  const advice = hydration.session !== undefined
    ? ''
    : ' Without a session name, a payload that first reaches the browser after a client switch (sign-in, sign-out, ' +
      'another account) cannot say whose it is. Name the session on both sides: connect({ url, session: sessionId }) ' +
      'for the api the server renders with and for the browser\'s client, where sessionId is a random id kept with the ' +
      'signed-in session (the same on both sides, never a credential nor derived from one).';
  console.warn(`tactiql: <Hydrate> did not restore what the server sent into the page's client: ${why}. Its readers ask the client instead.${advice}`);
}

/** Tabs whose refusal was said (see `noteRefused`). */
export const notedTabs = new Set<string>();

/** The payloads each client restored, by their results. */
const restoredPayloads = new WeakMap<Client, WeakSet<object>>();
/** When each payload arrived: the first time a component rendered it. */
const arrivals = new WeakMap<object, number>();

function arrival(results: object): number {
  let at = arrivals.get(results);
  if (at === undefined) arrivals.set(results, (at = now()));
  return at;
}

/** Hands components showing older data what was restored for them since, as the network's answer. */
export function flush(client: Client): void {
  const hydration = hydrations.get(client);
  if (!hydration?.later.size) return;
  const keys = [...hydration.later];
  hydration.later.clear();
  for (const key of keys) if (hydration.restored.has(key)) hand(hydration, key);
}

export function hand(hydration: Hydration, key: number): void {
  const operation = hydration.operations.get(key);
  const restored = hydration.restored.get(key);
  if (!operation || !restored || !hydration.push) return;
  hydration.restored.delete(key);
  enter(hydration, operation, restored, !sameResponse(hydration.delivered.get(key), restored));
  // `miss`: what a cache exchange marks on what it passes on; the runtime counts it as an answer.
  hydration.push(resultOf(operation, restored.result, 'miss'));
}

/**
 * Gives a client's query a result as the network's answer would come (`miss`): through the cache,
 * which keeps it, to the readers of the operation. A `<Later>`'s retry of one part gives the query
 * its result with that part (see parts.ts). False for a client made without this module's exchanges
 * (an app's own urql client): nothing could take it there.
 */
export function answerWith(client: Client, result: OperationResult): boolean {
  const hydration = hydrations.get(client);
  if (!hydration?.push) return false;
  hydration.latest.set(result.operation.key, now());
  hydration.push(result);
  return true;
}

/** Whether `answerWith` can give the client's queries a result. */
export function canAnswer(client: Client): boolean {
  return !!hydrations.get(client)?.push;
}

/** The tab changed data itself (an accepted mutation result): results fetched before it are older. */
export function changedHere(client: Client): void {
  const hydration = hydrations.get(client);
  if (hydration) hydration.changed = now();
}
