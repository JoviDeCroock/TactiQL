/**
 * On a server: what a render records of the results its client fetched (one record per key), what
 * a `<Hydrate>` takes of them to send, and the rest of first parts it sends once they are in.
 */
import type { Client, OperationResult } from '@urql/core';
import { currentRender, rendersInStream } from '@tactiql/runtime/request';
import { isPartError } from '../reasons.ts';
import { copyDirectives, directivesOfClient, type DirectiveValues, directiveValuesOf, fingerprintsOf } from '../directives.ts';
import { now } from '../clock.ts';
import { type ConnectOptions, type Hydration, type HydrationPayload, hydrations, noteSharedUnscoped, onServer, renderRecord, type SentResult, serialize, unsaidDirectives } from '../hydration.ts';
import { sharedRender } from './tabs.ts';

declare const process: { env: { NODE_ENV?: string } };

/**
 * On a server, what the browser is sent of a result the network brought for a query: one record
 * per key, written here only. Each response is numbered (`r`), and each result of it (`n`: 0 the
 * first part, then 1, 2, …) with its state: `open` while more comes, then `complete`, or `ended`
 * when its stream was cut (once urql made a result of every payload that came). A response that
 * ended is final: urql's own last result of a cut stream says nothing new and is not sent again.
 * A server that does not stream (`stream`, see `streams`) records a response in parts once it
 * is complete: a first part would show in the browser as all of it.
 */
export function record(hydration: Hydration, key: number, result: OperationResult, at: number): void {
  const told = hydration.told.get(key);
  if (told) told.results++;
  const previous = hydration.fetched.get(key);
  // A response the network told no payloads of (one not in parts) is whole in each result.
  const fresh = !previous || (told ? told.fresh : previous.state !== 'open');
  if (!fresh && previous.state !== 'open') return;
  const state = told?.cut && told.results >= told.payloads ? 'ended' : result.hasNext ? 'open' : 'complete';
  if (state === 'open' && !(hydration.stream ?? rendersInStream)) return;
  write(hydration, key, result, at, fresh ? undefined : previous, state);
}

/** Writes the key's record: the next number of `previous`'s response, or the first of a new one. */
export function write(hydration: Hydration, key: number, result: OperationResult, at: number, previous: SentResult | undefined, state: 'open' | 'complete' | 'ended'): void {
  const told = hydration.told.get(key);
  if (told) told.fresh = false;
  const sent: SentResult = {
    ...serialize(result, at, state === 'open'),
    r: previous ? previous.r! : nextResponse(hydration, key),
    n: previous ? previous.n! + 1 : 0,
    state,
    ...(state === 'ended' ? { why: 'cut' } : {}),
  };
  fetchedResults.set(sent, result);
  hydration.fetched.set(key, sent);
  for (const waiter of [...hydration.waiters]) waiter();
}

/** The number of a new response of `key`: one more than the last of that key. */
function nextResponse(hydration: Hydration, key: number): number {
  const number = (hydration.responses.get(key) ?? 0) + 1;
  hydration.responses.set(key, number);
  return number;
}

/*
 * Development: `shared: true` is the app's word that what the api fetches is the same for
 * every visitor, and one cache serves them all. Two ways it is not kept are said, once per
 * url: `fetchOptions` given as a function that returns other options from one call to the
 * next (a visitor's header read per request), and the api made again with other options
 * (made per request from the visitor's session, so not one for every request). Anything
 * else the options vary by is out of sight: the promise is the app's.
 */
/** Per url, the options each shared api was made with, in order (the latest last). */
const sharedOptions = new Map<string, string[]>();
const saidShared = new Set<string>();

function sayShared(url: string, why: string): void {
  if (saidShared.has(url)) return;
  saidShared.add(url);
  console.error(
    `tactiql: connect({ url: ${JSON.stringify(url)}, shared: true }) ${why}: shared: true says what the api fetches is the same for ` +
      "every visitor, and one cache serves them all, so one visitor's data would answer another's. Make an api of a visitor's data " +
      'per request without shared: export const getApi = cache(async () => connect({ url, fetchOptions })) from React (with ' +
      'clientComponentsAsVisitor: true for client components); keep shared: true for the same options in every request.',
  );
}

function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_key, each: unknown) => (typeof each === 'function' ? `fn:${String(each)}` : each)) ?? '';
}

export function checkShared(options: Omit<ConnectOptions, 'clientComponentsAsVisitor' | 'shared'>): void {
  const { url } = options;
  const print = fingerprint(options);
  // A hot reload makes it again with new options, once per edit; an api made per request with
  // each visitor's options comes back to options it had before (Ada, Grace, Ada): that is said.
  let seen = sharedOptions.get(url);
  if (!seen) sharedOptions.set(url, (seen = []));
  if (seen.at(-1) !== print) {
    if (seen.includes(print)) sayShared(url, 'was made again with options it had before, after others (it is made per request, with each visitor\'s)');
    seen.push(print);
    if (seen.length > 32) seen.shift();
  }
  const given = options.fetchOptions;
  if (typeof given === 'function') {
    let first: string | undefined;
    (options as { fetchOptions?: unknown }).fetchOptions = () => {
      const made = given();
      const now = fingerprint(made);
      if (first === undefined) first = now;
      else if (now !== first) sayShared(url, 'has fetchOptions that differ from one request to the next');
      return made;
    };
  }
}

/** A definition's request ran on this client in the render running now: that render's `<Hydrate>` sends its result. */
export function trackDefinition(client: Client, key: number, settles?: Promise<unknown>, waited = false): void {
  const hydration = hydrations.get(client);
  const record = hydration && renderRecord(hydration, true);
  if (!record) return;
  record.keys.add(key);
  // What the call brought is what the client recorded of the key as it settles (a cache's answer:
  // what the server fetched of it before); one that rejects (aborted) brings nothing.
  const keep = () => void record.own.set(key, hydration.fetched.get(key));
  if (!settles) return keep();
  // Chained on the call's own promise as it starts: kept before its caller goes on (a `<Hydrate>` right after `await api.preload()`).
  const pending = settles.then(keep, () => {
    // Aborted: it brought nothing to keep.
  });
  if (!waited) return;
  record.pending.add(pending);
  void pending.finally(() => record.pending.delete(pending));
}

/**
 * Whether a query in parts answers with its first part here: on a server, for a client made
 * with `connect({ stream: true })`, outside a render whose output serves other visitors (a
 * prerender, a `'use cache'` scope: what it keeps is the complete result).
 */
export function streams(client: Client): boolean {
  const hydration = hydrations.get(client);
  return onServer() && !!hydration && (hydration.stream ?? rendersInStream) && !sharedRender(currentRender());
}

/** The results a server fetched with errors, by what is sent of them (see `asSent`). */
export const fetchedResults = new WeakMap<SentResult, OperationResult>();

/**
 * A result as it is sent, its errors marked as a part's where they are: which are is known once
 * the result went through the whole client (see `isPartError`), after this exchange recorded it.
 */
export function asSent(sent: SentResult): SentResult {
  const result = fetchedResults.get(sent);
  if (!result?.error?.graphQLErrors.some(isPartError)) return sent;
  return { ...sent, error: serialize(result, sent.at).error };
}

/**
 * Whether a result a server fetched fails as a whole, so the browser asks again instead: a
 * network error, or an error that is no part's (a part's error is its `<Later>`'s, shown the
 * same way after hydration, see parts.ts).
 */
export const failsWhole = (result: SentResult): boolean =>
  !!result.error && (!!result.error.networkError || result.error.graphQLErrors.some((each) => typeof each === 'string' || !each.part));

/** Whether `<Hydrate>` can send what this client fetched: it was made by `connect(options)`. */
export function hydrates(client: Client): boolean {
  return hydrations.has(client);
}

/** Resolves when the preloads the render running now started on this client so far are in (not another request's). */
export function settled(client: Client): Promise<void> {
  const hydration = hydrations.get(client);
  const record = hydration && renderRecord(hydration, false);
  return record?.pending.size ? Promise.all(record.pending).then(() => undefined) : Promise.resolve();
}

/**
 * The results of the definitions the render running now ran on this client (see `renderOf`)
 * that no `<Hydrate>` of it sent yet, or that are newer than what one sent (a boundary that
 * streams later fetched them again), and the config of the browser's client. Never what another
 * render ran: a client that serves many requests (`shared: true`) holds theirs too, and outside
 * a known render it sends nothing. Ad-hoc `api.query()` results are left out: their
 * operations belong to the server module that wrote them, nothing in the browser asks for
 * them. Failed results are left out (the browser asks again), except for the errors of parts,
 * which their `<Later>` shows after hydration as on the server.
 */
export function takeHydration(client: Client, url?: string, directives?: DirectiveValues | false): HydrationPayload {
  const hydration = hydrations.get(client);
  if (!hydration) {
    throw new Error(
      'tactiql: <Hydrate api={api}> takes an api made by connect(options), e.g. connect({ url }): its client records what it ' +
        'fetches for the browser. An api of a client you made yourself has nothing to send.',
    );
  }
  const results: Record<string, SentResult> = {};
  const record = renderRecord(hydration, false);
  if (!record && hydration.shared) noteSharedUnscoped(hydration);
  for (const key of record?.keys ?? []) {
    // What this render's own call brought: another render of a shared api may have fetched the key since.
    const fetched = record!.own.get(key);
    const result = fetched && asSent(fetched);
    if (!result || failsWhole(result) || record!.sent.get(key) === fetched) continue;
    record!.sent.set(key, fetched);
    results[key] = result;
  }
  let config = url && url !== hydration.config.url ? { ...hydration.config, url, serverUrl: hydration.config.url } : hydration.config;
  // What the browser's client sends for the config's operation directives: what `<Hydrate directives>`
  // says, never the api's own values. Without the prop a boundary's client is the one above it.
  if (directives !== undefined) config = { ...config, directives: directives && copyDirectives(directives) };
  else {
    // Not said (a JavaScript app, a cast: the types require it of an api whose config names them): the
    // browser's client sends none of their values, as with `false`, and development says so.
    const named = directivesOfClient(client);
    if (named.length) {
      config = { ...config, directives: false };
      if (process.env.NODE_ENV !== 'production' && !unsaidDirectives.has(client)) {
        unsaidDirectives.add(client);
        console.warn(
          `tactiql: <Hydrate api={api}> of the api of ${hydration.config.url} is given no \`directives\`, and its operations are written ` +
            `with the config's operation directives (${named.map((name) => `@${name}`).join(', ')}): the browser's client sends none of ` +
            'their values, as with directives={false}. Say what it sends, as you say its url: ' +
            '<Hydrate api={api} directives={{ ... }}>, the values the browser may know, or directives={false}.',
        );
      }
    }
  }
  // Development: what the server's values were, by fingerprint only, for the browser to tell its own apart.
  const fingerprints = process.env.NODE_ENV !== 'production' ? fingerprintsOf(directiveValuesOf(client)) : undefined;
  return {
    results, sentAt: now(), request: hydration.request, ...(hydration.session !== undefined ? { session: hydration.session } : {}), config,
    ...(fingerprints ? { directives: fingerprints } : {}),
  };
}

/**
 * On a server that streams: the rest of the first parts a `<Hydrate>` sends (`results` with
 * `hasNext`), once each response ended (its last part, a failure, a cut stream): what the
 * browser hydrates the parts' HTML from. A promise, which React passes to the client
 * component and streams when it resolves; undefined when nothing is to come. Sent once:
 * a later `<Hydrate>` sends only what is newer.
 */
export function restOfHydration(client: Client, results: Record<string, SentResult>): Promise<Record<string, SentResult>> | undefined {
  const hydration = hydrations.get(client);
  const keys = Object.entries(results).filter(([, result]) => result.hasNext).map(([key]) => Number(key));
  // The record of the render whose <Hydrate> sent `results` (it runs now, not when the rest comes).
  const record = hydration && renderRecord(hydration, false);
  if (!hydration || !record || !keys.length) return undefined;
  return new Promise((resolve) => {
    const check = () => {
      if (keys.some((key) => !hydration.fetched.has(key) || !!hydration.fetched.get(key)!.hasNext)) return;
      hydration.waiters.delete(check);
      // Taken once the last result went through the whole client: which errors are a part's is
      // known then (see `asSent`), a microtask after this exchange recorded it.
      queueMicrotask(() => {
        const rest: Record<string, SentResult> = {};
        for (const key of keys) {
          const fetched = hydration.fetched.get(key)!;
          const result = asSent(fetched);
          record.sent.set(key, fetched);
          if (!failsWhole(result)) rest[key] = result;
        }
        resolve(rest);
      });
    };
    hydration.waiters.add(check);
    check();
  });
}
