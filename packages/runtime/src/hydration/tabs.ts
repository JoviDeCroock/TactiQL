/**
 * Which client serves: the tab's client by config, the `<Hydrate>` boundaries mounted in a tab, and
 * on a server the HTML pass's client, made from the visitor's options filed for it.
 */
import { cacheExchange, type Client, type Exchange, getOperationName, type Operation } from '@urql/core';
import { canonicalDirectives } from '../directives.ts';
import { now } from '../clock.ts';
import { currentRender, type RenderScope } from '@tactiql/runtime/request';
import { filter, pipe } from 'wonka';
import { type BrowserClientConfig, type ConnectOptions, createClient, hydrations, onServer, restores } from '../hydration.ts';
import { notedTabs, requestOwners } from './restore.ts';
import { claimStreamed } from './streamed.ts';

declare const process: { env: { NODE_ENV?: string } };

/** The tab's clients, by config: one per tab, whichever `<Hydrate>` renders first. */
const tabClients = new Map<string, Client>();

/** The id of the tab's client for a config, as the browser has it. */
export const tabId = (config: BrowserClientConfig): string => {
  const { serverUrl: _, ...browser } = config;
  // Equal values of the config's operation directives name the same client, in whatever order they were given.
  if (browser.directives) browser.directives = canonicalDirectives(browser.directives);
  return JSON.stringify(browser);
};

/**
 * The client of the browser tab for a config. On the server (rendering client components
 * to HTML) every call makes a new one: a module-level client would share data between requests.
 */
export function tabClient(config: BrowserClientConfig): Client {
  restores();
  const { serverUrl, directives, ...rest } = config;
  // `<Hydrate directives>`: the values its client sends (`false`: none).
  const browser = { ...rest, ...(directives ? { directives } : {}) };
  const id = tabId(config);
  if (onServer()) return createClient({ ...browser, url: serverUrl ?? browser.url }, id);
  let client = tabClients.get(id);
  if (!client) tabClients.set(id, (client = createClient(browser, id)));
  return client;
}

/*
 * The visitor's options for the HTML pass. React renders server components and client
 * components on a server as two layers that share no module instance, no `cache()` and no
 * async context, but one `globalThis` per process (also on the edge runtime): `<Hydrate>`,
 * given an api whose options are the visitor's (`clientComponentsAsVisitor`), files those
 * options there under a random handle and passes the client component only the handle; the
 * HTML pass makes its client from them. The options never leave the server: the handle is
 * all the page holds, it names an entry in this process's memory, and the entry is gone
 * when the response ends (the framework's `after()`) or, as a backstop, some minutes after
 * it was filed. A handle that finds nothing (an aborted request, a prerender's hole
 * rendered later, a runtime without a shared global) gives a client with the url only,
 * silently. The browser never looks a handle up.
 */

/** How long an entry may stay when nothing released it (no `after()` in the framework). */
export const VISITOR_TTL = 5 * 60_000;

interface Filed {
  options: ConnectOptions;
  at: number;
  /** The HTML pass's client, made from the options the first time a boundary asks: one per handle, however often React renders it again. */
  client?: Client;
}

/** The registry, one per process: shared by both layers of a server render. */
function visitors(): Map<string, Filed> {
  const global = globalThis as { [key: symbol]: Map<string, Filed> | undefined };
  return (global[Symbol.for('tactiql.visitors')] ??= new Map());
}

/** 128 random bits, as hex. */
function randomHandle(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Files a client's visitor options for the HTML pass of this request, returning the handle
 * (undefined when the client is no visitor's). Entries older than `VISITOR_TTL` go first.
 * `release` is the framework's way to run something when the response ended.
 */
export function fileVisitor(client: Client, release: (run: () => void) => boolean, at = now()): string | undefined {
  const options = hydrations.get(client)?.visitor;
  if (!options) return undefined;
  const registry = visitors();
  for (const [handle, filed] of registry) if (at - filed.at > VISITOR_TTL) registry.delete(handle);
  const handle = randomHandle();
  registry.set(handle, { options, at });
  release(() => registry.delete(handle));
  return handle;
}

/** How many entries the registry holds: for tests. */
export const visitorsFiled = (): number => visitors().size;

/**
 * A visitor's api in a cache whose entries answer every visitor (`'use cache'`,
 * `unstable_cache`): what it fetched would be kept for the next visitor. Thrown, naming the
 * cache and the two ways out; anything else goes on.
 */
export function refuseVisitorIn(scope: RenderScope | undefined, what: string): void {
  if (scope?.kind !== 'cache') return;
  const where = scope.name === 'unstable-cache' ? 'unstable_cache()' : "a 'use cache' function or component";
  throw new Error(
    `tactiql: an api with clientComponentsAsVisitor: true ${what} inside ${where}, whose result is kept for every visitor: ` +
      "one visitor's data would answer the next. Mark it 'use cache: private' (kept for this visitor only), or fetch outside " +
      'the cached function and pass it what it needs.',
  );
}

/** Refuses a fetch by a visitor's api inside a cache shared by every visitor (see `refuseVisitorIn`). */
export function refuseInSharedCache(client: Client, operation: string): void {
  if (!onServer() || !hydrations.get(client)?.visitor) return;
  refuseVisitorIn(currentRender(), `fetched ${operation}`);
}

/** Whether a client's options are the visitor's (`clientComponentsAsVisitor`). */
export const isVisitorClient = (client: Client): boolean => !!hydrations.get(client)?.visitor;

/** Whether a client was made once for every request on purpose (`shared: true`). */
export const isSharedClient = (client: Client): boolean => !!hydrations.get(client)?.shared;

/** The options of a client the HTML pass would go without (`fetchOptions`, `fetch`, `exchanges`). */
export const serverOnlyOptions = (client: Client): string[] => hydrations.get(client)?.serverOnly ?? [];

/**
 * The client the server's HTML pass uses under a `<Hydrate>`: made from the options filed
 * under `handle` when there are some (the visitor's), else from the browser's config, as
 * the browser's would be. In the browser it is always the tab's client.
 */
export function htmlPassClient(config: BrowserClientConfig, handle: string | undefined, withheld: boolean | undefined): Client {
  if (!onServer()) return tabClient(config);
  const visitor = visitorClient(config, handle);
  if (visitor) return visitor;
  const client = tabClient(config);
  const hydration = hydrations.get(client);
  if (hydration && withheld && process.env.NODE_ENV !== 'production') hydration.withheld = true;
  return client;
}

/**
 * On a server: the HTML pass's client made from the visitor's options filed under `handle`,
 * or undefined (no handle, or its entry is gone). A boundary given one renders from it,
 * whatever client is above it (another `<Hydrate>`'s, a Provider's): its api says so.
 */
export function visitorClient(config: BrowserClientConfig, handle: string | undefined): Client | undefined {
  if (!onServer() || handle === undefined) return undefined;
  restores();
  // A handle in an HTML pass that is no visitor's request: the request's payload rendered
  // again as a prerender (Next.js does, with Cache Components: in development it validates
  // every page so, after the response). Asking there sends the query a second time for HTML
  // nobody receives, as the visitor while the entry is filed and anonymously once it is
  // gone: what the payload holds is answered, nothing is sent.
  if (sharedRender(currentRender())) return createClient({ url: config.url, exchanges: [cacheExchange, unanswered] }, tabId(config));
  const filed = visitors().get(handle);
  // With the values `<Hydrate directives>` gives the browser's client: the HTML pass renders as the browser will.
  return filed && (filed.client ??= createClient({ ...filed.options, ...(config.directives ? { directives: config.directives } : {}) }, tabId(config)));
}

/** A render whose output serves more than one visitor (a prerender, a shared cache). */
export const sharedRender = (scope: RenderScope | undefined): boolean => scope?.kind === 'prerender' || scope?.kind === 'cache';

/** In place of the exchange that sends: takes every operation and answers none (what was restored is answered before it). */
const unanswered: Exchange = () => (operations) => pipe(operations, filter((_operation): _operation is never => false));

/** On a server: the server request each client a Provider gave a `<Hydrate>` served first. */
const providedFor = new WeakMap<Client, unknown>();
/** Provided clients seen in two server requests: made once for the server process. */
const providedToMany = new WeakSet<Client>();

/**
 * On a server, whether a `<Hydrate>` may render this request from the client a urql
 * Provider above it gives, and restore the request's payload into it: only while that
 * client served no other request (`request` names this one). A client made once for the
 * server process (a module-level client in a `'use client'` layout) holds what each request
 * fetched, and its cache would answer the next visitor's client components with the last
 * one's data; from its second request on the boundary renders from a client of its own, as
 * without a Provider. In the browser the Provider's client is always the one.
 */
export function servesThisRequest(client: Client, request: unknown): boolean {
  if (!onServer()) return true;
  if (providedToMany.has(client)) return false;
  if (request === undefined) return true;
  if (!providedFor.has(client)) {
    providedFor.set(client, request);
    return true;
  }
  if (providedFor.get(client) === request) return true;
  providedToMany.add(client);
  console.warn(
    'tactiql: the urql Provider above <Hydrate> gives a client that serves more than one server request (it was made once, at ' +
      'module level): its cache holds what an earlier request fetched. <Hydrate> renders this request\'s client components from a ' +
      'client of its own instead, as without a Provider, and restores nothing into the shared one; the browser keeps the ' +
      'Provider\'s client. Make the client per request, e.g. const [client] = useState(() => connect({ url }).client) in the ' +
      'component with the Provider.',
  );
  return false;
}

const noted = new Set<string>();

/** Development: a client component's query the HTML pass sent without the options of the api above it. */
export function noteWithheld(operation: Operation): void {
  const name = getOperationName(operation.query) ?? 'a query';
  if (noted.has(name)) return;
  noted.add(name);
  console.warn(
    `tactiql: ${name} was sent by the server's HTML pass (a client component's query) without the options of the api given to ` +
      `the nearest <Hydrate> above that component (the api of ${operation.context.url}, with fetchOptions, fetch or exchanges): ` +
      "the server rendered it as an anonymous visitor. If that api is the signed-in visitor's, add clientComponentsAsVisitor: true " +
      "to its connect(); never for an api that holds the server's own token (a layout's service api): render the component under " +
      "a <Hydrate> of the visitor's api instead, which uses its own api's options also inside another <Hydrate>. Or fetch it " +
      'in a server component, where the api has its options: void api.preload(definition, arg).',
  );
}

/**
 * The client of the tab's last mounted `<Hydrate>`, by tab, kept after every boundary of the
 * tab unmounted (a route without one): a boundary that mounts later under another client
 * (a Provider whose client the app swapped meanwhile) has a client that replaced it (see
 * `nameTab`). Held weakly: a client that is gone keeps nothing alive, and cannot be the new
 * one either. A tab's first boundary has nothing to compare with (a first load, a reload);
 * the page a back-forward cache restores keeps its clients.
 */
const lastBoundary = new Map<string, WeakRef<Client>>();

/** For tests: forgets which clients the tabs' boundaries had, and whose each server request was (a new page). */
export function forgetBoundaries(): void {
  lastBoundary.clear();
  mountedBoundaries.clear();
  requestOwners.clear();
  notedTabs.clear();
}

/** The `<Hydrate>` boundaries mounted in the browser, by tab, and how many of each client. */
const mountedBoundaries = new Map<string, Map<Client, number>>();

/**
 * In the browser, a mounted `<Hydrate>` of this tab has this client: while it is, another
 * client named for the tab replaced it (see `nameTab`). Returns the unmount.
 */
export function mountBoundary(client: Client, tab: string): () => void {
  let clients = mountedBoundaries.get(tab);
  if (!clients) mountedBoundaries.set(tab, (clients = new Map()));
  // Boundaries of other clients mounted now stay mounted beside this one: the page has both
  // (a client the app swapped unmounted its boundaries before this one mounts).
  const hydration = hydrations.get(client);
  for (const other of clients.keys()) {
    const companion = other === client ? undefined : hydrations.get(other);
    if (!hydration || !companion) continue;
    hydration.companions.add(companion);
    companion.companions.add(hydration);
  }
  clients.set(client, (clients.get(client) ?? 0) + 1);
  lastBoundary.set(tab, new WeakRef(client));
  return () => {
    const count = (clients.get(client) ?? 1) - 1;
    if (count > 0) clients.set(client, count);
    else clients.delete(client);
  };
}

/**
 * In the browser, the client of a `<Hydrate>` boundary of this tab (the tab's own, or the
 * app's in a urql Provider): it takes what the server's inserted HTML sent for the tab, as
 * the tab's client would. It replaced another client (`replaced`; while a boundary of
 * another client of the tab is mounted; or the tab's last boundary had another one, also
 * after it unmounted: a Provider whose client the app swapped on a route without one): from
 * now on it takes only what was restored into it, or names its session (see `successor`).
 * A companion (a client whose boundaries were mounted beside this one's: two Providers on
 * one page) is no other client here: neither replaced the other.
 */
export function nameTab(client: Client, tab: string, replaced = false): void {
  const hydration = hydrations.get(client);
  if (!hydration) return;
  restores();
  const mounted = mountedBoundaries.get(tab);
  const last = lastBoundary.get(tab)?.deref();
  // Another client: one whose boundaries were never mounted beside this one's.
  const other = (candidate: Client | undefined) => candidate !== client && !(candidate && hydration.companions.has(hydrations.get(candidate)!));
  if (replaced || (mounted && [...mounted.keys()].some(other)) || (lastBoundary.has(tab) && other(last))) hydration.successor = true;
  hydration.tabs.add(tab);
  claimStreamed(hydration);
}
