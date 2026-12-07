/**
 * Handing what a server fetched to the browser: the clients `connect(options)` makes carry
 * urql's `ssrExchange`, and remember which of their requests ran definitions. `<Hydrate>`
 * (see `hydrate.ts`) sends those results, the tab's client restores them, and a client
 * component's `startQuery(definition, arg)` reads them on its first render without a
 * request. Nothing here imports a view library.
 */
import {
  Client,
  cacheExchange,
  fetchExchange,
  ssrExchange,
  type ClientOptions,
  type Exchange,
  type RequestPolicy,
  type SSRData,
  type SSRExchange,
} from '@urql/core';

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

/** What one `<Hydrate>` sends to the browser: the results of definitions, and how to make the tab's client. */
export interface HydrationPayload {
  results: SSRData;
  config: BrowserClientConfig;
}

interface Hydration {
  ssr: SSRExchange;
  config: BrowserClientConfig;
  /** Request keys of definitions run on the client (`fetch`, `preload`): what `<Hydrate>` sends. */
  definitions: Set<number>;
  /** Keys a `<Hydrate>` sent already: the next one sends what was fetched since. */
  sent: Set<number>;
  /** Preloads on their way: a `<Hydrate>` waits for them, they are for the components below it. */
  pending: Set<Promise<unknown>>;
}

const hydrations = new WeakMap<Client, Hydration>();

/** Whether a value is a urql client rather than the options to make one. */
export function isClient(value: unknown): value is Client {
  return typeof value === 'object' && value !== null && typeof (value as Client).executeQuery === 'function';
}

/**
 * A urql client with `ssrExchange` in front of the exchange that sends (the last one of
 * `exchanges`, `fetchExchange` by default). On a server (no `window`) it records what it
 * fetches, for `<Hydrate>`; in a browser, and in the tab's client, it hands out what was
 * restored into it once, without a request.
 */
export function createClient(options: ConnectOptions, restoring = typeof window !== 'undefined'): Client {
  const ssr = ssrExchange({ isClient: restoring });
  const exchanges: Exchange[] = [...(options.exchanges ?? [cacheExchange, fetchExchange])];
  exchanges.splice(Math.max(0, exchanges.length - 1), 0, ssr);
  const client = new Client({ ...options, exchanges });
  const config: BrowserClientConfig = { url: options.url };
  if (options.preferGetMethod !== undefined) config.preferGetMethod = options.preferGetMethod;
  if (options.requestPolicy !== undefined) config.requestPolicy = options.requestPolicy;
  hydrations.set(client, { ssr, config, definitions: new Set(), sent: new Set(), pending: new Set() });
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
 * The results of definitions this client has that no `<Hydrate>` sent yet, and the
 * config of the browser's client. Ad-hoc `api.query()` results are left out: their
 * operations belong to the server module that wrote them, nothing in the browser asks for them.
 */
export function takeHydration(client: Client, url?: string): HydrationPayload {
  const hydration = hydrations.get(client);
  if (!hydration) {
    throw new Error(
      'nogql: <Hydrate api={api}> takes an api made by connect(options), e.g. connect({ url }): its client records what it ' +
        'fetches for the browser. An api of a client you made yourself has nothing to send.',
    );
  }
  const all = hydration.ssr.extractData();
  const results: SSRData = {};
  for (const key of hydration.definitions) {
    const result = all[key];
    if (!result || hydration.sent.has(key) || result.error) continue;
    hydration.sent.add(key);
    results[key] = result;
  }
  const config = url && url !== hydration.config.url ? { ...hydration.config, url, serverUrl: hydration.config.url } : hydration.config;
  return { results, config };
}

/** Restores results into a client made here; a client of your own without `ssrExchange` cannot take them. */
export function restore(client: Client, results: SSRData): void {
  const hydration = hydrations.get(client);
  if (!hydration) {
    if (Object.keys(results).length) {
      throw new Error(
        'nogql: <Hydrate> found a urql Provider above it whose client was not made by connect(options): it cannot restore ' +
          'what the server fetched. Make that client with connect({ url, ... }).client, or remove the Provider.',
      );
    }
    return;
  }
  hydration.ssr.restoreData(results);
}

/** The tab's clients, by config: one per tab, whichever `<Hydrate>` renders first. */
const tabClients = new Map<string, Client>();

/**
 * The client of the browser tab for a config. On the server (rendering client components
 * to HTML) every call makes a new one: a module-level client would share data between requests.
 */
export function tabClient(config: BrowserClientConfig): Client {
  const { serverUrl, ...browser } = config;
  if (typeof window === 'undefined') return createClient({ ...browser, url: serverUrl ?? browser.url }, true);
  const id = JSON.stringify(browser);
  let client = tabClients.get(id);
  if (!client) tabClients.set(id, (client = createClient(browser, true)));
  return client;
}
