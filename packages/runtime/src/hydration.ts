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
 * a request. A restored result counts as fetched when the server's request for the page
 * started, so it never replaces what the tab fetched or changed itself (a mutation's
 * result, `api.accept`) after that, however late its part of the page arrives; two results
 * of one request are compared by when the server fetched them. Server and browser clocks
 * are never compared: when the request started is counted back from when its first
 * payload (or script) arrived in the tab, by how long the server had been on the request
 * when it sent it, which is when the page's HTML began to arrive, not when a later chunk
 * did. A change the tab made while a payload was on its way is kept all the same: the
 * values of mutations and accepted results stay over a restored result (it answers a
 * request from before them) until a request sent after them answers.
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

/** The server's request a payload belongs to: every `<Hydrate>` and script of one render sends the same. */
export interface SentRequest {
  /** Unique per request (per client `connect(options)` made). */
  id: string;
  /** When the request started (its client was made), by the clock of its results' `at`. */
  startedAt: number;
}

/** What one `<Hydrate>` sends to the browser: the results of definitions, and how to make the tab's client. */
export interface HydrationPayload {
  results: Record<string, SentResult>;
  /** When it was sent, by the same clock as each result's `at`: how old each result was then. */
  sentAt: number;
  /**
   * The request it is part of. Without one (a payload made by hand) it is a request of its
   * own, which started when its oldest result was fetched.
   */
  request?: SentRequest | undefined;
  config: BrowserClientConfig;
}

/** When a result a server sent was fetched, as the tab can tell (see the rule above). */
interface Fetched {
  /** When the server's request started, by this process's clock. */
  at: number;
  /** The request's id, when the payload named it. */
  request: string | undefined;
  /** When the server fetched it, by the server's clock: compared only with results of the same request. */
  fetchedAt: number;
}

interface Restored extends Fetched {
  result: SentResult;
}

/** Whether `a` was fetched after `b`: within one request by the server's clock, otherwise by when their requests started. */
const newer = (a: Fetched, b: Fetched): boolean =>
  a.request !== undefined && a.request === b.request ? a.fetchedAt > b.fetchedAt : a.at > b.at;

interface Hydration {
  config: BrowserClientConfig;
  /**
   * The names of the tab's clients this is (a config, as the browser has it): what streamed
   * results name. A tab's client has its config's; a client of the app's own under
   * `<Hydrate>` (a urql Provider) takes the boundary's (see `nameTab`).
   */
  tabs: Set<string>;
  /** The server renders that stream what this client fetched (see `openStream`). */
  renders: number;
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
  /** The restored result the client last handed out for a query, until the network answers it again. */
  held: Map<number, Fetched>;
  /** When each request of a server started, by this process's clock (see `startOf`). */
  starts: Map<string, number>;
  /** The request this client serves, on a server: what its payloads and scripts name. */
  request: SentRequest;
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
          hydration.held.delete(key);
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
    tabs: new Set(tab === undefined ? [] : [tab]),
    renders: 0,
    fetched: new Map(),
    definitions: new Set(),
    sent: new Map(),
    pending: new Set(),
    restored: new Map(),
    used: new Set(),
    latest: new Map(),
    held: new Map(),
    starts: new Map(),
    request: { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, startedAt: Date.now() },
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
  return { results, sentAt: Date.now(), request: hydration.request, config };
}

/**
 * When the request a payload is part of started, by this process's clock: counted back from
 * when it arrived by how long the server had been on the request when it sent it. Its first
 * payload to arrive gives it (one that arrives later, a slow chunk of the stream, cannot
 * make the request look newer than that).
 */
function startOf(hydration: Hydration, request: SentRequest | undefined, sentAt: number, arrived: number, results: Record<string, SentResult | undefined>): number {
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
function holdsNewer(hydration: Hydration, key: number, fetched: Fetched): boolean {
  if (fetched.at <= hydration.changed) return true;
  const held = hydration.held.get(key);
  if (held) return !newer(fetched, held);
  return fetched.at <= (hydration.latest.get(key) ?? -Infinity);
}

/** The tab's client hands out a restored result: what it holds for the key now. */
function hold(hydration: Hydration, key: number, restored: Restored): void {
  hydration.latest.set(key, restored.at);
  hydration.held.set(key, { at: restored.at, request: restored.request, fetchedAt: restored.fetchedAt });
  hydration.used.add(key);
}

/** The result a server sent for this request, once: the next request of the key follows its policy. */
function take(hydration: Hydration, key: number): SentResult | undefined {
  let restored = hydration.restored.get(key);
  hydration.restored.delete(key);
  const streamed = takeStreamed(hydration, key);
  if (streamed && !holdsNewer(hydration, key, streamed) && (!restored || newer(streamed, restored))) restored = streamed;
  if (!restored) return undefined;
  hold(hydration, key, restored);
  return restored.result;
}

/**
 * Restores what a server sent into a client made here (a client of your own without the
 * exchange cannot take it). `arrived` is when the payload arrived, by this process's clock.
 * What is newer than what components on screen show is handed to them by `flush`, after
 * they rendered (in a layout effect), so the update reaches them as an answer would.
 */
export function restore(client: Client, payload: Pick<HydrationPayload, 'results' | 'sentAt' | 'request'>, arrived = arrival(payload.results)): void {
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
  const at = startOf(hydration, payload.request, payload.sentAt, arrived, payload.results);
  for (const [id, result] of Object.entries(payload.results)) {
    const key = Number(id);
    const fetched: Fetched = { at, request: payload.request?.id, fetchedAt: result.at };
    if (holdsNewer(hydration, key, fetched)) continue;
    const known = hydration.restored.get(key);
    if (known && !newer(fetched, known)) continue;
    hydration.restored.set(key, { result, ...fetched });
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
  hold(hydration, key, restored);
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
  return hydration.restored.has(key) || hasStreamed(hydration.tabs, key) || (hydrating && hydration.used.has(key));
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
  /** The server's request whose HTML sent it. */
  request?: SentRequest;
  /** When the script ran, by the browser's clock. */
  arrived: number;
  results: Record<string, SentResult | undefined>;
}

const STREAMED = Symbol.for('nogql.streamed');

function streamedList(): Streamed[] {
  return ((globalThis as { [STREAMED]?: Streamed[] })[STREAMED] ??= []);
}

function hasStreamed(tabs: Set<string>, key: number): boolean {
  if (onServer() || !tabs.size) return false;
  return streamedList().some((entry) => tabs.has(entry.tab) && entry.results[key]);
}

function takeStreamed(hydration: Hydration, key: number): Restored | undefined {
  if (onServer() || !hydration.tabs.size) return undefined;
  const entries = streamedList().filter((entry) => hydration.tabs.has(entry.tab));
  // Every script of a request that arrived tells when it started (the earliest counts).
  const starts = entries.map((entry) => startOf(hydration, entry.request, entry.sentAt, entry.arrived, entry.results));
  let found: Restored | undefined;
  entries.forEach((entry, index) => {
    const result = entry.results[key];
    if (!result) return;
    delete entry.results[key];
    const fetched: Restored = { result, at: entry.request ? hydration.starts.get(entry.request.id)! : starts[index]!, request: entry.request?.id, fetchedAt: result.at };
    if (!found || newer(fetched, found)) found = fetched;
  });
  return found;
}

/** Characters that would end or change a script element, as JSON escapes them. */
const UNSAFE: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };

/**
 * In the browser, a client of the app's own (a urql Provider) under a `<Hydrate>`: it takes
 * what the server's inserted HTML sent for the boundary's tab, as the tab's client would.
 */
export function nameTab(client: Client, tab: string): void {
  hydrations.get(client)?.tabs.add(tab);
}

const warnedShared = new WeakSet<Client>();

/**
 * A server render streams what this client fetches (see `streamedScript`); whether it may.
 * A client more than one render streams from (made once for the server, at module level)
 * holds what each of them fetched, and nothing tells which render fetched what: it streams
 * nothing from then on, so no page sends another request's data. The browser asks again.
 */
export function openStream(client: Client): boolean {
  const hydration = hydrations.get(client);
  if (!hydration) return false;
  hydration.renders++;
  if (hydration.renders > 1 && !warnedShared.has(client)) {
    warnedShared.add(client);
    console.warn(
      'nogql: the client under <Hydrate> serves more than one server render (it was made once, at module level), so what client ' +
        'components fetch is not sent in the HTML (the browser asks again): another request\'s data must not reach this page. ' +
        'Make the client per request, e.g. const [client] = useState(() => connect({ url }).client) in the component with the Provider.',
    );
  }
  return true;
}

/**
 * The script that sends what a server's client fetched since the last one (results of
 * queries client components ran, which no `<Hydrate>` sent), named for the browser's tab
 * client `tab` (by default the one the client is), or undefined when there is nothing new.
 * Failed results are left out: the browser asks again.
 */
export function streamedScript(client: Client, tab?: string): string | undefined {
  const hydration = hydrations.get(client);
  if (!hydration || hydration.renders > 1) return undefined;
  const name = tab ?? hydration.tabs.values().next().value;
  if (name === undefined) return undefined;
  const results: Record<string, SentResult> = {};
  let any = false;
  for (const [key, result] of hydration.fetched) {
    if (result.error || hydration.streamedAt.get(key) === result.at) continue;
    hydration.streamedAt.set(key, result.at);
    results[key] = result;
    any = true;
  }
  if (!any) return undefined;
  const json = JSON.stringify({ tab: name, sentAt: Date.now(), request: hydration.request, results }).replace(/[<>&\u2028\u2029]/g, (character) => UNSAFE[character]!);
  return `(globalThis[Symbol.for("nogql.streamed")]??=[]).push(Object.assign(${json},{arrived:Date.now()}))`;
}
