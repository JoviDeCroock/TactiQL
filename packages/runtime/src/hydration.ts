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
import { cacheExchange, Client, type ClientOptions, CombinedError, type Exchange, fetchExchange, makeOperation, type Operation, type OperationResult, type RequestPolicy } from '@urql/core';
import { filter, makeSubject, map, merge, onPush, pipe, share } from 'wonka';
import { currentRender, requestSignal } from '@tactiql/runtime/request';
import { now, processUniqueId } from './clock.ts';
import { features } from './features.ts';
import { type DirectiveValues, forTactiqlClient, madeByTactiql, noteRun, setDirectiveValues } from './directives.ts';
import { documentCache } from './views.ts';
import { isPartError, listen, markPartError, markRestoredPart, markSentByServer, tagOf, withAfterCache } from './reasons.ts';
import { noteWithheld, refuseVisitorIn } from './hydration/tabs.ts';
import { checkShared, fetchedResults, record, streams, write } from './hydration/server.ts';
import { answerWith, canAnswer, enter, take } from './hydration/restore.ts';
import { awaitRest, clientsOf, restParts } from './hydration/rest.ts';
import { hasStreamed, type Patch } from './hydration/streamed.ts';

export { trackDefinition, streams, hydrates, settled, takeHydration, restOfHydration } from './hydration/server.ts';
export { followRest } from './hydration/rest.ts';
export { restore, ownsPayload, flush, answerWith, canAnswer, changedHere } from './hydration/restore.ts';
export { tabId, tabClient, VISITOR_TTL, fileVisitor, visitorsFiled, refuseInSharedCache, isVisitorClient, isSharedClient, serverOnlyOptions, htmlPassClient, visitorClient, sharedRender, servesThisRequest, forgetBoundaries, mountBoundary, nameTab } from './hydration/tabs.ts';
export { openStream, streamedScript } from './hydration/streamed.ts';

declare const process: { env: { NODE_ENV?: string } };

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
  /** The api's `stream` (when it says): the server's HTML pass renders client components from first parts too. */
  stream?: boolean;
  /**
   * `<Hydrate directives>`: the values of the config's operation directives the tab's client
   * sends (`false`: none). Absent when the boundary does not say: it renders from the client above.
   */
  directives?: DirectiveValues | false;
}

/**
 * What `connect(options)` takes: urql's client options (all of them reach the client:
 * `url`, `fetch`, `fetchOptions`, `preferGetMethod`, `requestPolicy`, ...), `exchanges`
 * optional (`cacheExchange` and `fetchExchange`), and three of tactiql's own.
 */
export type ConnectOptions = Omit<ClientOptions, 'exchanges'> & {
  exchanges?: Exchange[];
  /**
   * The values of the config's operation directives (`operationDirectives`), sent with every
   * operation the compiler wrote them on: `{ inContext: { country: 'CA' } }`. A value not given
   * is not sent. The generated `connect` types them.
   */
  directives?: DirectiveValues;
  /**
   * These options are the signed-in visitor's (their cookie or token in `fetchOptions`): the
   * queries client components run while the server renders them to HTML, under a
   * `<Hydrate>` given this api, go out with them too, as the visitor. Without it they go
   * out with the url only, as an anonymous visitor. Never for an api that holds the
   * server's own token: what client components fetch with it would be rendered into the
   * page. The options never reach the browser. `<Hydrate>` refuses (and says why) when the
   * api cannot be a visitor's: in a prerender or a `'use cache'` scope, or used by more
   * than one request.
   */
  clientComponentsAsVisitor?: boolean;
  /**
   * The api is made once and serves every request on purpose (public data only): no
   * warning when a `<Hydrate>` in another request gets it again, and no TACTIQL1186.
   */
  shared?: boolean;
  /**
   * An opaque id of the signed-in session, the same on the server (the api `<Hydrate>` is
   * given) and in the browser (the client of that session): a random id the app keeps with
   * its session, never a credential nor derived from one. A payload, or what the HTML pass
   * streamed, names the session it was rendered for, and the browser restores it only into a
   * client of that session: also after a switch (another account, a sign-out and back), a tab
   * restored from the back/forward cache, a payload the router kept. Without it, what first
   * reaches the browser after the page's client changed is refused (nothing proves whose it is).
   */
  session?: string;
  /**
   * The server renders with a renderer that streams (React's `renderToPipeableStream` or
   * `renderToReadableStream`; Next.js always does): a query in parts (`@defer`) answers with
   * its first part (`api.fetch`, `api.preload`, `startQuery`), the HTML of the rest of the
   * page streams at once with each `<Later>`'s `pending`, and each part's HTML follows when the
   * part came, with what the browser needs to hydrate it. The response stays open until its
   * last part came, failed or the stream was cut. Without it a server waits for the complete
   * result, as a renderer that cannot stream (`renderToString`) needs. In a render whose
   * output serves other visitors (a prerender, a `'use cache'` scope) it waits for the
   * complete result anyway: a cache never keeps half a result. By default the framework's
   * word: on under Next.js (`@tactiql/next`), off elsewhere.
   */
  stream?: boolean;
  /**
   * On a server: the signal of the visitor's response, or a function that gives it each time
   * the client sends a request (an api made once at module level reads each request's). When it
   * aborts (the visitor left, a redirect or a not-found page answered early), the queries and
   * subscriptions this client sent under it that are still open are torn down: the request to
   * the GraphQL server is aborted, and a query in parts reads no more of its response. A
   * mutation runs to its end (aborting its request would not undo it). By default the
   * framework's (`requestSignal` of `@tactiql/runtime/request`; under `@tactiql/next`, Next.js's
   * request), none elsewhere. Not read in the browser. A call's own `signal` (`api.fetch(q, {
   * signal })`) still aborts that call alone.
   */
  signal?: AbortSignal | (() => AbortSignal | undefined);
};

/** A result as it crosses to the browser (JSON text, as urql's `ssrExchange` sends it), and when it was fetched. */
export interface SentResult {
  data?: string;
  /** `part`: an error a part brought (its `<Later>` shows it, not the page). */
  error?: { graphQLErrors: (string | { message: string; path?: readonly (string | number)[]; extensions?: Record<string, unknown>; part?: true })[]; networkError?: string };
  hasNext?: boolean;
  /** When the result arrived, by the clock of the process that fetched it. */
  at: number;
  /**
   * Its response, numbered in the server's request (one per response of the key), and its own
   * number in that response: 0 the first part, then one more for each result since. The browser
   * applies a higher number of the response it holds and drops one it has (see `record`).
   */
  r?: number;
  n?: number;
  /**
   * `open`: more of the response comes; `complete`: it is all of it; `ended`: nothing more comes
   * though it said more would (`why`: `cut`, its stream ended early).
   */
  state?: 'open' | 'complete' | 'ended';
  why?: string;
}

/**
 * In a script after the response's first: what its number `from` gained since (`patch`, its
 * `[path, value]` pairs), with the response's numbers and `state`, and in `error` the errors it
 * added (see `increment`). No `data`, `hasNext` (its `state` tells) or `at` (the script's
 * `sentAt` stands in: it is sent in the flush after it arrived).
 */
export interface Increment extends Omit<SentResult, 'data' | 'hasNext' | 'at'> {
  at?: never;
  from: number;
  patch: Patch;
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
  /** The session it was rendered for (`connect({ session })` on the server), when the app names one. */
  session?: string | undefined;
  config: BrowserClientConfig;
  /**
   * Development: a fingerprint of each value of the config's operation directives the server's
   * api sent (`'inContext.country'` → a short hash), never the value. The browser warns when its
   * client's differ: the server's results are other requests than its own.
   */
  directives?: Readonly<Record<string, string>> | undefined;
}

/** When a result a server sent was fetched, as the tab can tell (see the rule above). */
export interface Fetched {
  /** When the server's request started, by this process's clock. */
  at: number;
  /** The request's id, when the payload named it. */
  request: string | undefined;
  /** When the server fetched it, by the server's clock: compared only with results of the same request. */
  fetchedAt: number;
}

export interface Restored extends Fetched {
  result: SentResult;
}

/**
 * Whether `a` was fetched after `b`: within one request by the numbers the server gave them
 * (see `record`), or by its clock where it gave none; otherwise by when their requests started.
 */
export const newer = (a: Fetched & { result?: SentResult }, b: Fetched & { result?: SentResult }): boolean => {
  if (a.request === undefined || a.request !== b.request) return a.at > b.at;
  const [x, y] = [a.result, b.result];
  if (x?.r !== undefined && y?.r !== undefined) return x.r !== y.r ? x.r > y.r : x.n! > y.n!;
  return a.fetchedAt > b.fetchedAt;
};

/** What one server render ran on a client, and what its `<Hydrate>`s sent of it. */
interface RenderRecord {
  /** Request keys of the definitions it ran (`fetch`, `preload`): what its `<Hydrate>` sends. */
  readonly keys: Set<number>;
  /**
   * By key, what its own call brought (the record of `fetched` as the call settled): what its
   * `<Hydrate>` sends, never what another render fetched of the key since. A call that failed to
   * settle (aborted) brings nothing.
   */
  readonly own: Map<number, SentResult | undefined>;
  /** What one of its `<Hydrate>`s sent of each key (the record of `fetched`): the next one sends what is newer. */
  readonly sent: Map<number, SentResult>;
  /** Its preloads on their way: its `<Hydrate>` waits for them, they are for the components below it. */
  readonly pending: Set<Promise<unknown>>;
}

/**
 * The server render running now, the same object for the whole render and for no other: with
 * React Server Components, React's request (see hydrate.ts, which sets it). Undefined where none
 * is known: React's renderers outside React Server Components, a worker, a script, a test.
 */
let renderOf: () => object | undefined = () => undefined;

/** Tells which server render runs now (see `renderOf`). */
export function setRenderScope(scope: () => object | undefined): void {
  renderOf = scope;
}

/**
 * The record of the render running now: its own one where it is known, else the client's record
 * of definitions run outside any known render. None for a client that serves many requests
 * (`shared: true`) outside a known render: nothing would tell one request's results from another's.
 */
export function renderRecord(hydration: Hydration, create: boolean): RenderRecord | undefined {
  const render = renderOf();
  if (!render) return hydration.shared ? undefined : hydration.unscoped;
  let record = hydration.byRender.get(render);
  if (!record && create) hydration.byRender.set(render, (record = { keys: new Set(), own: new Map(), sent: new Map(), pending: new Set() }));
  return record;
}

const notedSharedUnscoped = new WeakSet<Hydration>();

/** Development: a shared api's `<Hydrate>` where no render is known sends nothing; said once per api. */
export function noteSharedUnscoped(hydration: Hydration): void {
  if (process.env.NODE_ENV === 'production' || notedSharedUnscoped.has(hydration)) return;
  notedSharedUnscoped.add(hydration);
  const url = JSON.stringify(hydration.config.url);
  console.warn(
    `tactiql: <Hydrate> sends nothing of connect({ url: ${url}, shared: true }), and the browser asks for it again: the api holds ` +
      'every request\'s results, and outside React Server Components nothing tells which of them this page\'s render ran. ' +
      `Make the api where the request is handled (an Express route, a worker's fetch, Vite's SSR entry) and give it to this <Hydrate>: ` +
      `const api = connect({ url: ${url} }); ... <Hydrate api={api}>`,
  );
}

export interface Hydration {
  config: BrowserClientConfig;
  /**
   * The names of the tab's clients this is (a config, as the browser has it): what streamed
   * results name. A tab's client has its config's; a client of the app's own under
   * `<Hydrate>` (a urql Provider) takes the boundary's (see `nameTab`).
   */
  tabs: Set<string>;
  /** The session `connect({ session })` named: the payloads and scripts that name it are this client's. */
  session: string | undefined;
  /**
   * In the browser: this client became the page's after another one was (see `nameTab`).
   * What first reaches the browser since may have been rendered for the other client: it
   * takes nothing nobody restored yet, unless its session names this client's.
   */
  successor: boolean;
  /**
   * In the browser: the clients whose `<Hydrate>` boundaries were mounted at the same time as
   * one of this one's (two Providers on one page: a nested layout, a widget). Neither replaced
   * the other: a boundary of a companion mounted is no switch (see `nameTab`).
   */
  companions: Set<Hydration>;
  /** Development: what this client refused was said once (see `noteRefused`). */
  noted: boolean;
  /** The server renders that stream what this client fetched (see `openStream`). */
  renders: number;
  /** What this client fetched from the network, by request key, on a server: what is sent to the browser. */
  fetched: Map<number, SentResult>;
  /**
   * Per server render (see `renderOf`): the request keys of the definitions it ran on the client
   * (`fetch`, `preload`), what its `<Hydrate>` sends, and what one sent of each. A client that
   * serves many requests (`shared: true`) holds every request's results; a page gets its own.
   */
  byRender: WeakMap<object, RenderRecord>;
  /** The same for definitions run where no render is known (see `renderOf`). */
  unscoped: RenderRecord;
  /**
   * On a server: the payloads of the latest response in parts of each key the network told, and
   * the results urql made of them (see `record`); `fresh` until a result of it was recorded.
   */
  told: Map<number, { payloads: number; results: number; cut: boolean; fresh: boolean }>;
  /**
   * On a server: how many responses of each key `record` numbered (each its `r`). By key, so a
   * number says nothing of the responses of other keys (another request's, on a shared client).
   */
  responses: Map<number, number>;
  /**
   * In the browser: the response a server sent that the key's readers were handed, as far as
   * they have it (whole, with its numbers): what the next number of it applies to.
   */
  delivered: Map<number, Restored>;
  /** Results a server sent, for the next request of their key. */
  restored: Map<number, Restored>;
  /** Keys whose result from a server the client handed out: what React still hydrates of the page reads them too. */
  used: Set<number>;
  /** When the client last got a result for each query, by this process's clock. */
  latest: Map<number, number>;
  /** The restored result the client last handed out for a query, until the network answers it again. */
  held: Map<number, Restored>;
  /** The queries the network answered complete since a server's first part of them reached their readers (see `awaitRest`). */
  completed: Set<number>;
  /** On a server: `connect({ signal })` (see `readUnder`). */
  signal: ConnectOptions['signal'];
  /** On a server: each request still open that a reader under a signal reads, with the signals of its readers, by key (see `readUnder`). */
  readers: Map<number, { operation: Operation; signals: Set<AbortSignal | null> }>;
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
  /** What a server's inserted HTML sent to the browser of each key: the record of `fetched` (see `streamedScript`). */
  streamed: Map<number, SentResult>;
  /** The options `connect()` was given, when they are the visitor's (`clientComponentsAsVisitor`): what `<Hydrate>` files. */
  visitor: ConnectOptions | undefined;
  /** `shared: true`: made once for every request on purpose. */
  shared: boolean;
  /** Which of its options stay on the server (`fetchOptions`, `fetch`, `exchanges`): what the HTML pass goes without. */
  serverOnly: string[];
  /** On the HTML pass's url-only client: the options of the api above that it went without, for the development note. */
  withheld: boolean;
  /** `connect({ stream })`: on a server, a query in parts answers with its first part (see `streams`); undefined, the framework's default. */
  stream: boolean | undefined;
  /**
   * In the browser: the operations a first part a server sent answered, by key, until the
   * rest comes (in a later script of the HTML, or the promise a `<Hydrate>` passed).
   */
  partial: Map<number, Operation>;
  /** On a server: what waits for a result it fetched to be complete (a `<Hydrate>`'s rest, see `restOfHydration`). */
  waiters: Set<() => void>;
  /** In the browser and the HTML pass: the rests `<Hydrate>` passed that are still on their way (see `followRest`). */
  rests: Set<Promise<unknown>>;
}

export const hydrations = new WeakMap<Client, Hydration>();
/** Development: the clients whose `<Hydrate>` was told it was given no `directives` (once each). */
export const unsaidDirectives = new WeakSet<Client>();

export const onServer = () => typeof window === 'undefined';

/** Whether a value is a urql client rather than the options to make one. */
export function isClient(value: unknown): value is Client {
  return typeof value === 'object' && value !== null && typeof (value as Client).executeQuery === 'function';
}

/** A result as it is sent: its data and errors as text. */
export function serialize(result: OperationResult, at: number, hasNext = !!result.hasNext): SentResult {
  const sent: SentResult = { at };
  if (result.data !== undefined) sent.data = JSON.stringify(result.data);
  if (hasNext) sent.hasNext = true;
  if (result.error) {
    sent.error = {
      graphQLErrors: result.error.graphQLErrors.map((error) =>
        isPartError(error)
          ? { message: error.message, ...(error.path ? { path: error.path } : {}), ...(error.extensions && Object.keys(error.extensions).length ? { extensions: error.extensions } : {}), part: true as const }
          : !error.path && !error.extensions ? error.message : { message: error.message, path: error.path!, extensions: error.extensions },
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
export function resultOf(operation: Operation, sent: SentResult, outcome: 'hit' | 'miss'): OperationResult {
  const error = sent.error
    ? new CombinedError({ graphQLErrors: sent.error.graphQLErrors.map((each) => (typeof each === 'object' && each.part ? { message: each.message, path: each.path, extensions: each.extensions } : each)) as never, networkError: sent.error.networkError ? new Error(sent.error.networkError) : undefined })
    : undefined;
  // The errors parts brought are their `<Later>`'s here too (see parts.ts `pageError`).
  sent.error?.graphQLErrors.forEach((each, index) => typeof each === 'object' && each.part && markPartError(error!.graphQLErrors[index]!));
  // `undefined`, not left out: urql lays this context over the operation's own.
  const restored = makeOperation(operation.kind, operation, { ...operation.context, tactiqlStamp: undefined, meta: { ...operation.context.meta, cacheOutcome: outcome } });
  markSentByServer(restored);
  if (sent.hasNext) markRestoredPart(restored);
  return {
    operation: restored,
    data: sent.data !== undefined ? JSON.parse(sent.data) : undefined,
    error,
    extensions: undefined,
    stale: false,
    hasNext: !!sent.hasNext,
  };
}

/**
 * A reader that left and came back (or whose variables came back) while the rest of a first part a
 * server sent is on its way: the first part its readers held, as a cache that lacks the part asks
 * for it (Graphcache). The rest follows to this ask (see `awaitRest`). What asks on purpose (a
 * refetch, a poll, a mutation's re-ask: `network-only`, or a reason other than a mount) goes to the
 * network, and the rest that comes after its answer is older.
 */
function stillComing(hydration: Hydration, operation: Operation): Restored | undefined {
  const delivered = hydration.delivered.get(operation.key);
  if (!hydration.partial.has(operation.key) || delivered?.result.state !== 'open' || operation.context.requestPolicy === 'network-only') return undefined;
  const reason = tagOf(operation)?.reason;
  return reason === 'mount' || reason === 'arguments' || reason === 'directives' ? delivered : undefined;
}

/** First of a client's exchanges: what runs, including what a cache answers. */
const tracking = (hydration: Hydration): Exchange => ({ forward, client }) => (operations$) =>
  forward(
    pipe(
      operations$,
      onPush((operation) => {
        if (operation.kind === 'query') {
          hydration.operations.set(operation.key, operation);
          // The call's own values of the config's directives, by key: what its result's data carries (see `noteAskedIn`).
          noteRun(client, operation);
          hydration.running.add(operation.key);
          // The rest of a first part, kept while nothing read it (between a render and its commit,
          // see `restParts`): handed to this reader, which a cache answers with the first part.
          if (hydration.partial.has(operation.key) && hydration.restored.has(operation.key)) queueMicrotask(() => restoring?.restParts(hydration));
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
const hydrating = (hydration: Hydration): Exchange => ({ forward, client }) => {
  const pushed = makeSubject<OperationResult>();
  hydration.push = pushed.next;
  return (operations$) => {
    const decided$ = pipe(
      operations$,
      map((operation) => ({ operation, sent: restoring?.decide(hydration, client, operation) })),
      share,
    );
    const served$ = pipe(
      decided$,
      filter((decided) => decided.sent !== undefined),
      map((decided) => restoring!.served(decided.operation, decided.sent!)),
    );
    const forwarded$ = pipe(
      forward(
        pipe(
          decided$,
          filter((decided) => decided.sent === undefined),
          map((decided) => decided.operation),
          onPush((operation) => {
            if (hydration.withheld && operation.kind === 'query') restoring?.noteWithheld(operation);
            if (onServer() && operation.kind === 'teardown') hydration.readers.delete(operation.key);
          }),
        ),
      ),
      onPush((result) => {
        const at = now();
        const { kind, key } = result.operation;
        if (!result.hasNext) hydration.readers.delete(key);
        if (kind === 'query') {
          hydration.latest.set(key, at);
          hydration.held.delete(key);
          if (!result.hasNext && !result.stale && result.data != null) hydration.completed.add(key);
          else hydration.completed.delete(key);
          // A server records what it fetched, for `<Hydrate>` and for the HTML it streams.
          if (onServer() && !result.stale) record(hydration, key, result, at);
        } else if (kind === 'mutation') {
          hydration.changed = at;
        }
      }),
    );
    return merge([served$, forwarded$, pushed.source]);
  };
};

/**
 * What hands a client's readers the results a server sent: taking one for a request (`take`,
 * `stillComing`), the rest of a first part (`awaitRest`, `restParts`), what the HTML pass streamed
 * (`hasStreamed`). Filled by the code that first gives a client any, all of it `<Hydrate>`'s:
 * `restore`, `nameTab`, a tab's client (`tabClient`, `visitorClient`). Until then no client has
 * anything restored, streamed or awaited (`restored`, `tabs` and `partial` are written only there
 * and from here), so a request goes on as it would with it filled, and an app that never hydrates
 * ships none of it. Read as each operation passes, never kept by a client: one `connect()` made
 * before `<Hydrate>`'s chunk loaded takes what is restored into it.
 */
interface Restoring {
  decide(hydration: Hydration, client: Client, operation: Operation): SentResult | undefined;
  served(operation: Operation, sent: SentResult): OperationResult;
  restParts(hydration: Hydration): void;
  hasStreamed(hydration: Hydration, key: number): boolean;
  noteWithheld(operation: Operation): void;
}
let restoring: Restoring | undefined;
export const restores = (): void => void (restoring ??= { decide, served: (operation, sent) => resultOf(operation, sent, 'hit'), restParts, hasStreamed, noteWithheld });

/** The result a server sent that answers this request, handed to its readers (see `hydrating`); undefined: it goes on. */
function decide(hydration: Hydration, client: Client, operation: Operation): SentResult | undefined {
  const taken = operation.kind === 'query' ? (take(hydration, operation.key) ?? stillComing(hydration, operation)) : undefined;
  if (taken) enter(hydration, operation, taken, true);
  const sent = taken?.result;
  // A first part (`stream: true`): the rest follows in the HTML, for this operation.
  if (sent?.hasNext) awaitRest(hydration, client, operation);
  return sent;
}

/** On a server, by signal: the clients with readers under it (see `readUnder`). */
const readingUnder = new WeakMap<AbortSignal, Set<Hydration>>();

/**
 * On a server, a reader of a query or a subscription (`executeRequestOperation`), under the
 * signal of the visitor's response it was asked for (`connect({ signal })`, by default the
 * framework's; `null`: none). urql shares one request among the readers of a key, the ones of
 * other responses too (an api made once for every request): the request is torn down when the
 * signal of every reader of it aborted, through the client, as when its readers leave: the fetch
 * is aborted, and urql holds nothing of the key after. A reader under no signal keeps it. A
 * mutation runs to its end.
 */
function readUnder(hydration: Hydration, operation: Operation): void {
  if (operation.kind !== 'query' && operation.kind !== 'subscription') return;
  const given = hydration.signal;
  const signal = (typeof given === 'function' ? given() : (given ?? requestSignal())) ?? null;
  let reading = hydration.readers.get(operation.key);
  if (!reading) hydration.readers.set(operation.key, (reading = { operation, signals: new Set() }));
  reading.operation = operation;
  reading.signals.add(signal);
  if (!signal) return;
  if (signal.aborted) return void queueMicrotask(() => aborted(signal, [hydration]));
  let hydrationsUnder = readingUnder.get(signal);
  if (!hydrationsUnder) {
    const under = (hydrationsUnder = new Set());
    readingUnder.set(signal, under);
    signal.addEventListener('abort', () => aborted(signal, [...under]), { once: true });
  }
  hydrationsUnder.add(hydration);
}

/** A signal aborted: each request read under it whose every reader's signal aborted is torn down. */
function aborted(signal: AbortSignal, under: Hydration[]): void {
  readingUnder.delete(signal);
  for (const hydration of under) {
    const client = clientsOf.get(hydration);
    for (const [key, reading] of [...hydration.readers]) {
      if (!reading.signals.delete(signal)) continue;
      if ([...reading.signals].some((each) => !each || !each.aborted)) continue;
      hydration.readers.delete(key);
      client?.reexecuteOperation(makeOperation('teardown', reading.operation, reading.operation.context));
    }
  }
}

/**
 * An exchange whose debug events go nowhere. urql's development build stamps each with `Date.now()`, which stops a
 * prerender of Next.js (see clock.ts); they are for the browser's devtools, and a server has none.
 */
const withoutDebugEvents = (exchange: Exchange): Exchange => (input) => exchange({ ...input, dispatchDebug: () => {} });

/**
 * A urql client with the exchanges of hydration around the user's: one in front that sees
 * every query, and one before the exchange that sends (the last one of `exchanges`,
 * `fetchExchange` by default). On a server (no `window`) it records what it fetches, for
 * `<Hydrate>`; restored results are handed out without a request.
 */
export function createClient(given: ConnectOptions, tab?: string): Client {
  const { clientComponentsAsVisitor, shared, session, stream, signal, directives, ...options } = given;
  if (clientComponentsAsVisitor && shared) {
    throw new Error(
      'tactiql: connect({ clientComponentsAsVisitor: true, shared: true }): an api made once for every request is no visitor\'s. ' +
        'Make the visitor\'s api per request (cache(() => connect({ url, fetchOptions, clientComponentsAsVisitor: true })) from React), ' +
        'and keep shared: true for an api of public data without it.',
    );
  }
  if (shared && onServer() && process.env.NODE_ENV !== 'production') checkShared(options);
  if (clientComponentsAsVisitor && onServer()) refuseVisitorIn(currentRender(), 'was made');
  const config: BrowserClientConfig = { url: options.url };
  if (options.preferGetMethod !== undefined) config.preferGetMethod = options.preferGetMethod;
  if (options.requestPolicy !== undefined) config.requestPolicy = options.requestPolicy;
  if (stream !== undefined) config.stream = stream;
  const hydration: Hydration = {
    config,
    tabs: new Set(tab === undefined ? [] : [tab]),
    session,
    successor: false,
    companions: new Set(),
    noted: false,
    renders: 0,
    fetched: new Map(),
    byRender: new WeakMap(),
    unscoped: { keys: new Set(), own: new Map(), sent: new Map(), pending: new Set() },
    restored: new Map(),
    used: new Set(),
    latest: new Map(),
    held: new Map(),
    completed: new Set(),
    starts: new Map(),
    request: { id: processUniqueId(), startedAt: now() },
    changed: -Infinity,
    operations: new Map(),
    running: new Set(),
    push: undefined,
    streamed: new Map(),
    told: new Map(),
    responses: new Map(),
    delivered: new Map(),
    later: new Set(),
    visitor: clientComponentsAsVisitor ? options : undefined,
    shared: !!shared,
    serverOnly: (['fetchOptions', 'fetch', 'exchanges'] as const).filter((key) => options[key] !== undefined),
    withheld: false,
    stream,
    signal,
    readers: new Map(),
    partial: new Map(),
    waiters: new Set(),
    rests: new Set(),
  };
  const exchanges: Exchange[] = [tracking(hydration), ...withAfterCache(forTactiqlClient(options.exchanges ?? [cacheExchange, fetchExchange]))];
  exchanges.splice(Math.max(1, exchanges.length - 1), 0, hydrating(hydration));
  const client = new Client({ ...options, exchanges: process.env.NODE_ENV !== 'production' && onServer() ? exchanges.map(withoutDebugEvents) : exchanges });
  madeByTactiql(client);
  // urql's document cache lets go of a query's result after a mutation of its types: what a view that left showed answers its next mount (see optimistic.ts `Retired`).
  if ((options.exchanges ?? [cacheExchange]).includes(cacheExchange)) documentCache(client);
  setDirectiveValues(client, directives);
  hydrations.set(client, hydration);
  clientsOf.set(hydration, client);
  // Views and parts read the record through the slot (hydration-reads.ts): a client has one only from here.
  features.hydration ??= { isRestored, streams, canAnswer, answerWith };
  // On a server, every reader, also one urql gives a request already on its way (its operation goes no further).
  const execute = client.executeRequestOperation.bind(client);
  client.executeRequestOperation = (operation) => {
    if (onServer()) readUnder(hydration, operation);
    return execute(operation);
  };
  // On a server, the payloads of each response in parts the network sends, for `record`: a
  // response cut midway ends with the last result urql made, and nothing more of it comes.
  if (onServer()) {
    listen(client, {
      payload: (operation, payload) => {
        if (operation.kind !== 'query' || payload.sent) return;
        const { key } = operation;
        if ('data' in payload) return void hydration.told.set(key, { payloads: 1, results: 0, cut: false, fresh: true });
        const told = hydration.told.get(key);
        if (!told) return;
        if (!payload.ended) return void told.payloads++;
        told.cut = true;
        // urql made a result of each payload already: the last one it recorded is all of it.
        const previous = hydration.fetched.get(key);
        const result = previous && fetchedResults.get(previous);
        if (told.results >= told.payloads && !told.fresh && previous?.state === 'open' && result) write(hydration, key, result, now(), previous, 'ended');
      },
    });
  }
  return client;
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
  return hydration.restored.has(key) || !!restoring?.hasStreamed(hydration, key) || (hydrating && hydration.used.has(key));
}
