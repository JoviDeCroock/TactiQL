/**
 * Handing what a server fetched to the browser: the clients `connect(options)` makes carry
 * the exchange below, and remember which of their requests ran definitions. `<Hydrate>`
 * (see `hydrate.ts`) sends those results, the tab's client restores them, and a client
 * component's `startQuery(definition, arg)` reads them on its first render without a
 * request. Nothing here imports a view library.
 *
 * The rule: a `<Hydrate>` gives its children the newest result its request has for each
 * query, and a result newer than what the tab's client holds replaces it for every reader
 * (the cache, and the components showing it), as an answer from the network would, without
 * a request. A result is newer when it was fetched after the tab's client last got one for
 * that query and after the tab last changed data itself (a mutation's result, `api.accept`).
 * Server and browser clocks are never compared: a result's age when the server sent it is
 * counted back from when it arrived in the tab (so it reads as newer than it is by the time
 * it took to arrive). A change the tab made while a payload was on its way is kept all the
 * same: the values of mutations and accepted results stay over a restored result (it
 * answers a request from before them) until a request sent after them answers.
 */
import {
  Client,
  CombinedError,
  cacheExchange,
  fetchExchange,
  makeOperation,
  type ClientOptions,
  type Exchange,
  type Operation,
  type OperationResult,
  type RequestPolicy,
} from '@urql/core';
import { filter, makeSubject, map, merge, onPush, pipe, share } from 'wonka';

/**
 * What the browser's client is made from: only what is safe to send there. Headers and
 * `fetchOptions` stay on the server (they may hold a server's credentials); exchanges are
 * functions. A client of your own goes in a urql `Provider` above `<Hydrate>`.
 */
export interface BrowserClientConfig {
  url: string;
  /**
   * The api's own url, when `<Hydrate url>` gives the browser another one: what the server
   * uses while it renders client components to HTML (a relative url cannot be fetched there).
   */
  serverUrl?: string;
  preferGetMethod?: boolean | 'force' | 'within-url-limit';
  requestPolicy?: RequestPolicy;
}

/** What `connect(options)` takes: urql's client options, `exchanges` optional (`cacheExchange` and `fetchExchange`). */
export type ConnectOptions = Omit<ClientOptions, 'exchanges'> & { exchanges?: Exchange[] };

/** A result as it crosses to the browser (JSON text, as urql's `ssrExchange` sends it), and when it was fetched. */
export interface SentResult {
  data?: string;
  error?: { graphQLErrors: (string | { message: string; path?: readonly (string | number)[]; extensions?: Record<string, unknown> })[]; networkError?: string };
  hasNext?: boolean;
  /** When the result arrived, by the clock of the process that fetched it. */
  at: number;
}

/** What one `<Hydrate>` sends to the browser: the results of definitions, and how to make the tab's client. */
export interface HydrationPayload {
  results: Record<string, SentResult>;
  /** When it was sent, by the same clock as each result's `at`: how old each result was then. */
  sentAt: number;
  config: BrowserClientConfig;
}

interface Restored {
  result: SentResult;
  /** When it was fetched, by this process's clock (see the rule above). */
  at: number;
}

interface Hydration {
  config: BrowserClientConfig;
  /** The tab's client this is (its config, as the browser has it): what streamed results name. */
  tab: string | undefined;
  /** What this client fetched from the network, by request key, on a server: what is sent to the browser. */
  fetched: Map<number, SentResult>;
  /** Request keys of definitions run on the client (`fetch`, `preload`): what `<Hydrate>` sends. */
  definitions: Set<number>;
  /** What a `<Hydrate>` sent of each key (when it was fetched): the next one sends what is newer. */
  sent: Map<number, number>;
  /** Preloads on their way: a `<Hydrate>` waits for them, they are for the components below it. */
  pending: Set<Promise<unknown>>;
  /** Results a server sent, for the next request of their key. */
  restored: Map<number, Restored>;
  /** Keys whose result from a server the client handed out: what React still hydrates of the page reads them too. */
  used: Set<number>;
  /** When the client last got a result for each query, by this process's clock. */
  latest: Map<number, number>;
  /** When data last changed here by other means: a mutation's result, an accepted one. */
  changed: number;
  /** The query operations the client ran, by key: a newer result for one is handed out as its answer. */
  operations: Map<number, Operation>;
  /** The queries running now (not torn down): components may show them. */
  running: Set<number>;
  /** Hands a result out of the exchange, as if the network answered. */
  push: ((result: OperationResult) => void) | undefined;
  /** Restored results of queries components show: handed to them after the render that restored them (see `flush`). */
  later: Set<number>;
  /** Keys a server's inserted HTML sent to the browser, with when the result was fetched (see `streamed`). */
  streamedAt: Map<number, number>;
}

const hydrations = new WeakMap<Client, Hydration>();

const onServer = () => typeof window === 'undefined';

/** Whether a value is a urql client rather than the options to make one. */
export function isClient(value: unknown): value is Client {
  return typeof value === 'object' && value !== null && typeof (value as Client).executeQuery === 'function';
}

/** A result as it is sent: its data and errors as text. */
function serialize(result: OperationResult, at: number): SentResult {
  const sent: SentResult = { at };
  if (result.data !== undefined) sent.data = JSON.stringify(result.data);
  if (result.hasNext) sent.hasNext = true;
  if (result.error) {
    sent.error = {
      graphQLErrors: result.error.graphQLErrors.map((error) =>
        !error.path && !error.extensions ? error.message : { message: error.message, path: error.path!, extensions: error.extensions },
      ),
    };
    if (result.error.networkError) sent.error.networkError = String(result.error.networkError);
  }
  return sent;
}

/**
 * A result sent by a server, as the answer to an operation of this client: one from before
 * any change the tab made since (the optimistic layer's stamp of a later request is left
 * out), so what the tab's mutations and accepted results show stays over it until a
 * request sent after them answers.
 */
function resultOf(operation: Operation, sent: SentResult, outcome: 'hit' | 'miss'): OperationResult {
  const { nogqlStamp: _, ...context } = operation.context as typeof operation.context & { nogqlStamp?: unknown };
  const error = sent.error
    ? new CombinedError({ graphQLErrors: sent.error.graphQLErrors as never, networkError: sent.error.networkError ? new Error(sent.error.networkError) : undefined })
    : undefined;
  return {
    operation: makeOperation(operation.kind, operation, { ...context, meta: { ...context.meta, cacheOutcome: outcome } }),
    data: sent.data !== undefined ? JSON.parse(sent.data) : undefined,
    error,
    extensions: undefined,
    stale: false,
    hasNext: !!sent.hasNext,
  };
}

/** First of a client's exchanges: what runs, including what a cache answers. */
const tracking = (hydration: Hydration): Exchange => ({ forward }) => (operations$) =>
  forward(
    pipe(
      operations$,
      onPush((operation) => {
        if (operation.kind === 'query') {
          hydration.operations.set(operation.key, operation);
          hydration.running.add(operation.key);
        } else if (operation.kind === 'teardown') {
          hydration.running.delete(operation.key);
        }
      }),
    ),
  );

/**
 * In front of the exchange that sends: hands a request of a query whose result a server
 * sent that result, whatever its request policy (it is the first render of hydrated data;
 * the policy applies to the requests after it), and records what comes back from the network.
 */
const hydrating = (hydration: Hydration): Exchange => ({ forward }) => {
  const pushed = makeSubject<OperationResult>();
  hydration.push = pushed.next;
  return (operations$) => {
    const decided$ = pipe(
      operations$,
      map((operation) => ({ operation, sent: operation.kind === 'query' ? take(hydration, operation.key) : undefined })),
      share,
    );
    const served$ = pipe(
      decided$,
      filter((decided) => decided.sent !== undefined),
      map((decided) => resultOf(decided.operation, decided.sent!, 'hit')),
    );
    const forwarded$ = pipe(
      forward(pipe(decided$, filter((decided) => decided.sent === undefined), map((decided) => decided.operation))),
      onPush((result) => {
        const now = Date.now();
        const { kind, key } = result.operation;
        if (kind === 'query') {
          hydration.latest.set(key, now);
          // A server records what it fetched, for `<Hydrate>` and for the HTML it streams.
          if (onServer() && !result.stale) hydration.fetched.set(key, serialize(result, now));
        } else if (kind === 'mutation') {
          hydration.changed = now;
        }
      }),
    );
    return merge([served$, forwarded$, pushed.source]);
  };
};

/**
 * A urql client with the exchanges of hydration around the user's: one in front that sees
 * every query, and one before the exchange that sends (the last one of `exchanges`,
 * `fetchExchange` by default). On a server (no `window`) it records what it fetches, for
 * `<Hydrate>`; restored results are handed out without a request.
 */
export function createClient(options: ConnectOptions, tab?: string): Client {
  const config: BrowserClientConfig = { url: options.url };
  if (options.preferGetMethod !== undefined) config.preferGetMethod = options.preferGetMethod;
  if (options.requestPolicy !== undefined) config.requestPolicy = options.requestPolicy;
  const hydration: Hydration = {
    config,
    tab,
    fetched: new Map(),
    definitions: new Set(),
    sent: new Map(),
    pending: new Set(),
    restored: new Map(),
    used: new Set(),
    latest: new Map(),
    changed: -Infinity,
    operations: new Map(),
    running: new Set(),
    push: undefined,
    streamedAt: new Map(),
    later: new Set(),
  };
  const exchanges: Exchange[] = [tracking(hydration), ...(options.exchanges ?? [cacheExchange, fetchExchange])];
  exchanges.splice(Math.max(1, exchanges.length - 1), 0, hydrating(hydration));
  const client = new Client({ ...options, exchanges });
  hydrations.set(client, hydration);
  return client;
}

/** A definition's request ran on this client: `<Hydrate>` sends its result. */
export function trackDefinition(client: Client, key: number, pending?: Promise<unknown>): void {
  const hydration = hydrations.get(client);
  if (!hydration) return;
  hydration.definitions.add(key);
  if (!pending) return;
  hydration.pending.add(pending);
  void pending.finally(() => hydration.pending.delete(pending));
}

/** Whether `<Hydrate>` can send what this client fetched: it was made by `connect(options)`. */
export function hydrates(client: Client): boolean {
  return hydrations.has(client);
}

/** Resolves when the preloads started on this client so far are in. */
export function settled(client: Client): Promise<void> {
  const hydration = hydrations.get(client);
  return hydration?.pending.size ? Promise.all(hydration.pending).then(() => undefined) : Promise.resolve();
}

/**
 * The results of definitions this client has that no `<Hydrate>` sent yet, or that are
 * newer than what one sent (a boundary that streams later fetched them again), and the
 * config of the browser's client. Ad-hoc `api.query()` results are left out: their
 * operations belong to the server module that wrote them, nothing in the browser asks for
 * them. Failed results are left out: the browser asks again.
 */
export function takeHydration(client: Client, url?: string): HydrationPayload {
  const hydration = hydrations.get(client);
  if (!hydration) {
    throw new Error(
      'nogql: <Hydrate api={api}> takes an api made by connect(options), e.g. connect({ url }): its client records what it ' +
        'fetches for the browser. An api of a client you made yourself has nothing to send.',
    );
  }
  const results: Record<string, SentResult> = {};
  for (const key of hydration.definitions) {
    const result = hydration.fetched.get(key);
    if (!result || result.error || hydration.sent.get(key) === result.at) continue;
    hydration.sent.set(key, result.at);
    results[key] = result;
  }
  const config = url && url !== hydration.config.url ? { ...hydration.config, url, serverUrl: hydration.config.url } : hydration.config;
  return { results, sentAt: Date.now(), config };
}

/** Whether the tab has something newer than a result fetched at `at` (this process's clock) for this key. */
function holdsNewer(hydration: Hydration, key: number, at: number): boolean {
  return at <= Math.max(hydration.latest.get(key) ?? -Infinity, hydration.changed);
}

/** The result a server sent for this request, once: the next request of the key follows its policy. */
function take(hydration: Hydration, key: number): SentResult | undefined {
  let restored = hydration.restored.get(key);
  hydration.restored.delete(key);
  const streamed = hydration.tab === undefined ? undefined : takeStreamed(hydration.tab, key);
  if (streamed && !holdsNewer(hydration, key, streamed.at) && (!restored || streamed.at > restored.at)) restored = streamed;
  if (!restored) return undefined;
  hydration.latest.set(key, restored.at);
  hydration.used.add(key);
  return restored.result;
}

/**
 * Restores what a server sent into a client made here (a client of your own without the
 * exchange cannot take it). `arrived` is when the payload arrived, by this process's clock.
 * What is newer than what components on screen show is handed to them by `flush`, after
 * they rendered (in a layout effect), so the update reaches them as an answer would.
 */
export function restore(client: Client, payload: Pick<HydrationPayload, 'results' | 'sentAt'>, arrived = arrival(payload.results)): void {
  const hydration = hydrations.get(client);
  if (!hydration) {
    if (Object.keys(payload.results).length) {
      throw new Error(
        'nogql: <Hydrate> found a urql Provider above it whose client was not made by connect(options): it cannot restore ' +
          'what the server fetched. Make that client with connect({ url, ... }).client, or remove the Provider.',
      );
    }
    return;
  }
  // A component renders again with the same payload: it was restored the first time.
  let done = restoredPayloads.get(client);
  if (!done) restoredPayloads.set(client, (done = new WeakSet()));
  if (done.has(payload.results)) return;
  done.add(payload.results);
  for (const [id, result] of Object.entries(payload.results)) {
    const key = Number(id);
    const at = arrived - (payload.sentAt - result.at);
    if (holdsNewer(hydration, key, at)) continue;
    const known = hydration.restored.get(key);
    if (known && known.at >= at) continue;
    hydration.restored.set(key, { result, at });
    if (!hydration.operations.has(key)) continue;
    // The client ran this query before: its cache holds an older result, which a cache-first
    // read would hand out. The newer one replaces it now, unless components show it (they
    // render it after this render, see `flush`); a server never has components to update.
    if (onServer() || !hydration.running.has(key)) hand(hydration, key);
    else hydration.later.add(key);
  }
}

/** The payloads each client restored, by their results. */
const restoredPayloads = new WeakMap<Client, WeakSet<object>>();
/** When each payload arrived: the first time a component rendered it. */
const arrivals = new WeakMap<object, number>();

function arrival(results: object): number {
  let at = arrivals.get(results);
  if (at === undefined) arrivals.set(results, (at = Date.now()));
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

function hand(hydration: Hydration, key: number): void {
  const operation = hydration.operations.get(key);
  const restored = hydration.restored.get(key);
  if (!operation || !restored || !hydration.push) return;
  hydration.restored.delete(key);
  hydration.latest.set(key, restored.at);
  hydration.used.add(key);
  // `miss`: what a cache exchange marks on what it passes on; the runtime counts it as an answer.
  hydration.push(resultOf(operation, restored.result, 'miss'));
}

/**
 * Whether a call site's first render reads what a server sent for this request: a result the
 * client has not handed out yet, or, while React hydrates the server's HTML (`hydrating`),
 * one it handed out. React hydrates a `Suspense` boundary after the rest of the page has
 * committed: a reader in it is part of the page the server rendered, not a later mount.
 */
export function isRestored(client: Client, key: number, hydrating = false): boolean {
  const hydration = hydrations.get(client);
  if (!hydration) return false;
  return hydration.restored.has(key) || (hydration.tab !== undefined && hasStreamed(hydration.tab, key)) || (hydrating && hydration.used.has(key));
}

/** The tab changed data itself (an accepted mutation result): results fetched before it are older. */
export function changedHere(client: Client): void {
  const hydration = hydrations.get(client);
  if (hydration) hydration.changed = Date.now();
}

/** The tab's clients, by config: one per tab, whichever `<Hydrate>` renders first. */
const tabClients = new Map<string, Client>();

/** The id of the tab's client for a config, as the browser has it. */
export const tabId = (config: BrowserClientConfig): string => {
  const { serverUrl: _, ...browser } = config;
  return JSON.stringify(browser);
};

/**
 * The client of the browser tab for a config. On the server (rendering client components
 * to HTML) every call makes a new one: a module-level client would share data between requests.
 */
export function tabClient(config: BrowserClientConfig): Client {
  const { serverUrl, ...browser } = config;
  const id = tabId(config);
  if (onServer()) return createClient({ ...browser, url: serverUrl ?? browser.url }, id);
  let client = tabClients.get(id);
  if (!client) tabClients.set(id, (client = createClient(browser, id)));
  return client;
}

/*
 * Results client components fetched while a server rendered them to HTML (a query no
 * server component fetched): a framework that lets a component add HTML ahead of what it
 * streams (Next.js: `useServerInsertedHTML`) sends them in a script, so the browser's first
 * render reads them instead of asking again. The script adds them to a global list.
 */

/** What one script of inserted HTML holds. */
interface Streamed {
  tab: string;
  sentAt: number;
  /** When the script ran, by the browser's clock. */
  arrived: number;
  results: Record<string, SentResult | undefined>;
}

const STREAMED = Symbol.for('nogql.streamed');

function streamedList(): Streamed[] {
  return ((globalThis as { [STREAMED]?: Streamed[] })[STREAMED] ??= []);
}

function hasStreamed(tab: string, key: number): boolean {
  if (onServer()) return false;
  return streamedList().some((entry) => entry.tab === tab && entry.results[key]);
}

function takeStreamed(tab: string, key: number): Restored | undefined {
  if (onServer()) return undefined;
  let found: Restored | undefined;
  for (const entry of streamedList()) {
    const result = entry.tab === tab ? entry.results[key] : undefined;
    if (!result) continue;
    delete entry.results[key];
    const at = entry.arrived - (entry.sentAt - result.at);
    if (!found || at > found.at) found = { result, at };
  }
  return found;
}

/** Characters that would end or change a script element, as JSON escapes them. */
const UNSAFE: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };

/**
 * The script that sends what a server's client fetched since the last one (results of
 * queries client components ran, which no `<Hydrate>` sent), or undefined when there is
 * nothing new. Failed results are left out: the browser asks again.
 */
export function streamedScript(client: Client): string | undefined {
  const hydration = hydrations.get(client);
  if (!hydration || hydration.tab === undefined) return undefined;
  const results: Record<string, SentResult> = {};
  let any = false;
  for (const [key, result] of hydration.fetched) {
    if (result.error || hydration.streamedAt.get(key) === result.at) continue;
    hydration.streamedAt.set(key, result.at);
    results[key] = result;
    any = true;
  }
  if (!any) return undefined;
  const json = JSON.stringify({ tab: hydration.tab, sentAt: Date.now(), results }).replace(/[<>&\u2028\u2029]/g, (character) => UNSAFE[character]!);
  return `(globalThis[Symbol.for("nogql.streamed")]??=[]).push(Object.assign(${json},{arrived:Date.now()}))`;
}
