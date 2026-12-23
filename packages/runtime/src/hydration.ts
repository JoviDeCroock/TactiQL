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
  getOperationName,
} from '@urql/core';
import { filter, makeSubject, map, merge, onPush, pipe, share, subscribe } from 'wonka';
// `@tactiql/next` puts Next.js's request store here (see `request.ts`).
import { currentRender, rendersInStream, requestSignal, type RenderScope } from '@tactiql/runtime/request';
import { now, processUniqueId } from './clock.ts';
import { features } from './features.ts';
import { canonicalDirectives, copyDirectives, directiveValuesOf, directivesOfClient, fingerprintsOf, forTactiqlClient, madeByTactiql, noteRun, setDirectiveValues, type DirectiveValues } from './directives.ts';
import { letGo } from './ledger.ts';
import { documentCache, replacedFor } from './views.ts';
import { isPartError, listen, markPartError, markRestComing, markRestoredPart, markSentByServer, mayComeInParts, tagOf, tellPayload, withAfterCache } from './reasons.ts';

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
interface Increment extends Omit<SentResult, 'data' | 'hasNext' | 'at'> {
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

/**
 * Whether `a` was fetched after `b`: within one request by the numbers the server gave them
 * (see `record`), or by its clock where it gave none; otherwise by when their requests started.
 */
const newer = (a: Fetched & { result?: SentResult }, b: Fetched & { result?: SentResult }): boolean => {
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
function renderRecord(hydration: Hydration, create: boolean): RenderRecord | undefined {
  const render = renderOf();
  if (!render) return hydration.shared ? undefined : hydration.unscoped;
  let record = hydration.byRender.get(render);
  if (!record && create) hydration.byRender.set(render, (record = { keys: new Set(), own: new Map(), sent: new Map(), pending: new Set() }));
  return record;
}

const notedSharedUnscoped = new WeakSet<Hydration>();

/** Development: a shared api's `<Hydrate>` where no render is known sends nothing; said once per api. */
function noteSharedUnscoped(hydration: Hydration): void {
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

interface Hydration {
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

const hydrations = new WeakMap<Client, Hydration>();
/** Development: the clients whose `<Hydrate>` was told it was given no `directives` (once each). */
const unsaidDirectives = new WeakSet<Client>();

const onServer = () => typeof window === 'undefined';

/** Whether a value is a urql client rather than the options to make one. */
export function isClient(value: unknown): value is Client {
  return typeof value === 'object' && value !== null && typeof (value as Client).executeQuery === 'function';
}

/** A result as it is sent: its data and errors as text. */
function serialize(result: OperationResult, at: number, hasNext = !!result.hasNext): SentResult {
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
function resultOf(operation: Operation, sent: SentResult, outcome: 'hit' | 'miss'): OperationResult {
  const { tactiqlStamp: _, ...context } = operation.context as typeof operation.context & { tactiqlStamp?: unknown };
  const error = sent.error
    ? new CombinedError({ graphQLErrors: sent.error.graphQLErrors.map((each) => (typeof each === 'object' && each.part ? { message: each.message, path: each.path, extensions: each.extensions } : each)) as never, networkError: sent.error.networkError ? new Error(sent.error.networkError) : undefined })
    : undefined;
  // The errors parts brought are their `<Later>`'s here too (see parts.ts `pageError`).
  sent.error?.graphQLErrors.forEach((each, index) => typeof each === 'object' && each.part && markPartError(error!.graphQLErrors[index]!));
  const restored = makeOperation(operation.kind, operation, { ...context, meta: { ...context.meta, cacheOutcome: outcome } });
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
const restores = (): void => void (restoring ??= { decide, served: (operation, sent) => resultOf(operation, sent, 'hit'), restParts, hasStreamed, noteWithheld });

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
  const client = new Client({ ...options, exchanges });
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
 * On a server, what the browser is sent of a result the network brought for a query: one record
 * per key, written here only. Each response is numbered (`r`), and each result of it (`n`: 0 the
 * first part, then 1, 2, …) with its state: `open` while more comes, then `complete`, or `ended`
 * when its stream was cut (once urql made a result of every payload that came). A response that
 * ended is final: urql's own last result of a cut stream says nothing new and is not sent again.
 * A server that does not stream (`stream`, see `streams`) records a response in parts once it
 * is complete: a first part would show in the browser as all of it.
 */
function record(hydration: Hydration, key: number, result: OperationResult, at: number): void {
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
function write(hydration: Hydration, key: number, result: OperationResult, at: number, previous: SentResult | undefined, state: 'open' | 'complete' | 'ended'): void {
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

function checkShared(options: Omit<ConnectOptions, 'clientComponentsAsVisitor' | 'shared'>): void {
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
  const pending = settles.then(keep, () => {});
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
const fetchedResults = new WeakMap<SentResult, OperationResult>();

/**
 * A result as it is sent, its errors marked as a part's where they are: which are is known once
 * the result went through the whole client (see `isPartError`), after this exchange recorded it.
 */
function asSent(sent: SentResult): SentResult {
  const result = fetchedResults.get(sent);
  if (!result?.error?.graphQLErrors.some(isPartError)) return sent;
  return { ...sent, error: serialize(result, sent.at).error };
}

/**
 * Whether a result a server fetched fails as a whole, so the browser asks again instead: a
 * network error, or an error that is no part's (a part's error is its `<Later>`'s, shown the
 * same way after hydration, see parts.ts).
 */
const failsWhole = (result: SentResult): boolean =>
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

/**
 * The rest `<Hydrate>` passed with first parts (see `restOfHydration`), in the browser and in
 * the server's HTML pass: once it is in, it is restored as a payload of the same server request,
 * and each operation a first part answered gets it (see `restParts`). Followed once per client.
 */
export function followRest(client: Client, rest: Promise<Record<string, SentResult>>, payload: Pick<HydrationPayload, 'sentAt' | 'request' | 'session'>, tab?: string): void {
  const hydration = hydrations.get(client);
  if (!hydration || hydration.rests.has(rest) || followed.has(rest)) return;
  followed.add(rest);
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
const followed = new WeakSet<object>();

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
 * When the request a payload is part of started, by this process's clock: counted back from
 * when it arrived by how long the server had been on the request when it sent it. Its first
 * payload to arrive gives it (one that arrives later, a slow chunk of the stream, cannot
 * make the request look newer than that).
 */
function startOf(hydration: Hydration, request: SentRequest | undefined, sentAt: number, arrived: number, results: Record<string, SentResult | Increment | undefined>): number {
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
  hydration.held.set(key, restored);
  hydration.used.add(key);
}

/** Whether two results a server sent are of one response (see `record`). */
const sameResponse = (a: Restored | undefined, b: Restored | undefined): boolean =>
  !!a && !!b && a.request === b.request && a.result.r !== undefined && a.result.r === b.result.r;

/** Whether `restored` is of the response the key's readers were handed, and they have it (or more): dropped. */
const hasAlready = (hydration: Hydration, key: number, restored: Restored): boolean => {
  const delivered = hydration.delivered.get(key);
  return sameResponse(delivered, restored) && !newer(restored, delivered!);
};

/**
 * The result a server sent for this request, once: the next request of the key follows its
 * policy. What the scripts brought of the response its readers hold applies to it; what they
 * have of it already is dropped.
 */
function take(hydration: Hydration, key: number): Restored | undefined {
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
function enter(hydration: Hydration, operation: Operation, restored: Restored, first: boolean): void {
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
const requestOwners = new Map<string, WeakRef<Hydration> | null>();
const requestOf = (tab: string | undefined, request: SentRequest | undefined) => (tab !== undefined && request ? `${tab}\n${request.id}` : undefined);
const ownerOf = (owner: WeakRef<Hydration> | null): Hydration | undefined => owner?.deref();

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
function noteRefused(hydration: Hydration, why: string): void {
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
const notedTabs = new Set<string>();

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

function hand(hydration: Hydration, key: number): void {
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

/**
 * The browser's clients that hold first parts a server sent (`stream: true`): the rest arrives in a later script of the page's HTML
 * (see `streamedList`), and is handed to the operation as the network's next payload would be.
 */
const awaiting = new Set<WeakRef<Hydration>>();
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
const clientsOf = new WeakMap<Hydration, Client>();

/** A first part whose rest is on its way, or no longer (see `restComing` in reasons.ts). */
function restAwaited(hydration: Hydration, operation: Operation | undefined, key: number): void {
  if (operation) hydration.partial.set(key, operation);
  else hydration.partial.delete(key);
  const client = clientsOf.get(hydration);
  if (client) markRestComing(client, key, !!operation);
}

function awaitRest(hydration: Hydration, client: Client, operation: Operation): void {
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
function restParts(hydration: Hydration): void {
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

/** The tab changed data itself (an accepted mutation result): results fetched before it are older. */
export function changedHere(client: Client): void {
  const hydration = hydrations.get(client);
  if (hydration) hydration.changed = now();
}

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
 * rendered later, a runtime without a shared global) gives today's url-only client,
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
function refuseVisitorIn(scope: RenderScope | undefined, what: string): void {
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
function noteWithheld(operation: Operation): void {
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
  /** The session it was rendered for (`connect({ session })`). */
  session?: string;
  /** When the script ran, by the browser's clock. */
  arrived: number;
  results: Record<string, SentResult | Increment | undefined>;
}

const STREAMED = Symbol.for('tactiql.streamed');

/** The lists whose `push` hands the rest of first parts on (see `restParts`). */
const watchedLists = new WeakSet<Streamed[]>();

function streamedList(): Streamed[] {
  const list = ((globalThis as { [STREAMED]?: Streamed[] })[STREAMED] ??= []);
  if (!onServer() && !watchedLists.has(list)) {
    watchedLists.add(list);
    // Each script pushes what it sends: the rest of a first part reaches its operation then,
    // before the HTML of its part (the script comes first).
    list.push = (...entries: Streamed[]) => {
      const length = Array.prototype.push.apply(list, entries);
      for (const ref of [...awaiting]) {
        const hydration = ref.deref();
        if (hydration) restParts(hydration);
        else awaiting.delete(ref);
      }
      return length;
    };
  }
  return list;
}

/**
 * Scripts some client of their tab took as its own, and which (see `claimStreamed`): the
 * first of the tab's clients named for it; only it (and the clients it shares with) takes
 * their results, whichever client asks later.
 */
const claimedStreams = new WeakMap<object, Hydration>();

/**
 * What the server's HTML pass streamed was fetched for the client the page was rendered
 * for. A script whose session (`connect({ session })`) names this client's is its own. Else
 * a script of a server request some client took (a payload of it, or an earlier script) is
 * that client's, whenever it arrives (a late Suspense chunk). One nobody took yet goes to
 * the first of the tab's clients named for it after it arrived, unless that client became
 * the page's after another one (`successor`): scripts are the document's first HTML
 * stream, rendered for the page's first client, never for one that came after.
 */
function claimStreamed(hydration: Hydration): void {
  if (onServer() || !hydration.tabs.size) return;
  for (const entry of streamedList()) {
    if (claimedStreams.has(entry) || !hydration.tabs.has(entry.tab)) continue;
    const request = requestOf(entry.tab, entry.request);
    if (entry.session !== undefined && hydration.session !== undefined) {
      if (entry.session !== hydration.session) continue;
    } else {
      const owner = request === undefined ? undefined : requestOwners.get(request);
      const taker = owner === undefined ? undefined : ownerOf(owner);
      if (owner !== undefined ? taker !== hydration && !(taker && sharesWith(hydration, taker)) : hydration.successor) continue;
    }
    claimedStreams.set(entry, hydration);
    if (request !== undefined && !ownerOf(requestOwners.get(request) ?? null)) requestOwners.set(request, new WeakRef(hydration));
  }
}

/**
 * Whether two clients take from each other's scripts: neither became the page's after another
 * one (two Providers of the page's first render, or companions). Each result goes to the
 * first of them that reads its key.
 */
const sharesWith = (hydration: Hydration, other: Hydration): boolean =>
  hydration.companions.has(other) || (!hydration.successor && !other.successor);

/** The scripts whose results this client takes: its own, and those of a client it shares with. */
function ownStreamed(hydration: Hydration): Streamed[] {
  if (onServer() || !hydration.tabs.size) return [];
  claimStreamed(hydration);
  return streamedList().filter((entry) => {
    const taker = claimedStreams.get(entry);
    if (taker === hydration) return true;
    return !!taker && hydration.tabs.has(entry.tab) && sharesWith(hydration, taker);
  });
}

/** Development: a script of the tab holds a result for this key that is not this client's (see `noteRefused`). */
function noteRefusedStreamed(hydration: Hydration, key: number): void {
  if (process.env.NODE_ENV === 'production' || hydration.noted) return;
  const own = ownStreamed(hydration);
  const refused = streamedList().find((entry) => entry.results[key] && hydration.tabs.has(entry.tab) && !own.includes(entry));
  if (!refused) return;
  noteRefused(hydration, refused.session !== undefined && hydration.session !== undefined
    ? 'what the HTML pass streamed names another session (connect({ session }))'
    : 'what the HTML pass streamed was rendered for the page\'s client before it changed (another account, a sign-out)');
}

/** Whether a script holds a result of the key for this client: one whole, or the next of the response its readers hold. */
function hasStreamed(hydration: Hydration, key: number): boolean {
  return ownStreamed(hydration).some((entry) => entry.results[key] && (!('from' in entry.results[key]) || hydration.delivered.has(key)));
}

/**
 * What the scripts this client takes brought for the key, in the order they ran, on top of
 * `base` (what it holds of the response): the newest whole result, with each increment of it
 * after it applied (see `applied`). Each it takes is taken from the page's list; an increment of
 * a response it does not hold is left there. Undefined when nothing is newer than `base`.
 */
function takeStreamed(hydration: Hydration, key: number, base?: Restored): Restored | undefined {
  const entries = ownStreamed(hydration);
  if (!entries.length) return undefined;
  // Every script of a request that arrived tells when it started (the earliest counts).
  const starts = entries.map((entry) => startOf(hydration, entry.request, entry.sentAt, entry.arrived, entry.results));
  let found = base;
  entries.forEach((entry, index) => {
    const result = entry.results[key];
    if (!result) return;
    if ('from' in result) {
      // An increment of a response this client does not hold stays for the client that does (a
      // client of the tab that shares its scripts, see `sharesWith`): one whose page is gone, its
      // own rest never come, takes nothing of the next page's.
      const grown = found && applied(found, result, entry.request?.id, entry.sentAt);
      if (!grown) return;
      delete entry.results[key];
      found = grown;
      return;
    }
    delete entry.results[key];
    const fetched: Restored = { result, at: entry.request ? hydration.starts.get(entry.request.id)! : starts[index]!, request: entry.request?.id, fetchedAt: result.at };
    if (!found || newer(fetched, found)) found = fetched;
  });
  return found === base ? undefined : found;
}

/** What data gained, as `[path, value]` pairs: each value set at its path (see `diff`). */
type Patch = [readonly (string | number)[], unknown][];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Adds to `out` what makes `before` into `after`: a key `after` has and `before` lacks, or a
 * value that changed, set at its path; objects and lists of the same length are followed into.
 * False when the root itself changed (nothing to set it at).
 */
function diff(before: unknown, after: unknown, path: (string | number)[], out: Patch): boolean {
  if (isRecord(before) && isRecord(after) && Object.keys(before).every((key) => key in after)) {
    for (const key of Object.keys(after)) {
      if (!(key in before)) out.push([[...path, key], after[key]]);
      else if (!diff(before[key], after[key], [...path, key], out)) return false;
    }
    return true;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return after.every((item, index) => diff(before[index], item, [...path, index], out));
  }
  if (before === after || (typeof before === 'object' && before !== null && JSON.stringify(before) === JSON.stringify(after))) return true;
  if (!path.length) return false;
  out.push([path, after]);
  return true;
}

/**
 * The script's entry for a later result of the response `last` was of: its numbers and state,
 * what its data gained since `last` (`patch`) and the errors it added. Undefined when it is
 * another response, or not one `last` grows into (the browser is sent it whole).
 */
function increment(last: SentResult, next: SentResult): Increment | undefined {
  if (last.r === undefined || last.r !== next.r || next.n! <= last.n! || last.data === undefined || next.data === undefined) return undefined;
  const patch: Patch = [];
  if (!diff(JSON.parse(last.data), JSON.parse(next.data), [], patch)) return undefined;
  const before = (last.error?.graphQLErrors ?? []).map((each) => JSON.stringify(each));
  const after = next.error?.graphQLErrors ?? [];
  if (!before.every((each, index) => index < after.length && JSON.stringify(after[index]) === each)) return undefined;
  const added = after.slice(before.length);
  const { data: _, error: __, hasNext: ___, at: ____, ...rest } = next;
  const error = added.length || next.error?.networkError ? { graphQLErrors: added, ...(next.error?.networkError ? { networkError: next.error.networkError } : {}) } : undefined;
  return { ...rest, from: last.n!, patch, ...(error ? { error } : {}) };
}

/**
 * In the browser, a response a server sent as far as `base` has it, with an increment of it
 * applied (see `increment`): one that starts at or before what `base` has, and brings more.
 * Undefined when it does not apply (another response, one that starts later, or what it has).
 */
function applied(base: Restored, more: Increment, request: string | undefined, sentAt: number): Restored | undefined {
  const held = base.result;
  if (base.request !== request || held.r === undefined || held.r !== more.r || more.from > held.n! || more.n! <= held.n! || held.data === undefined) return undefined;
  const data = JSON.parse(held.data) as unknown;
  try {
    for (const [path, value] of more.patch) {
      let target = data as Record<string | number, unknown>;
      for (const step of path.slice(0, -1)) target = target[step] as Record<string | number, unknown>;
      target[path[path.length - 1]!] = value;
    }
  } catch {
    return undefined;
  }
  // Errors the increment adds that the base has not (an increment from before what it holds repeats some).
  const known = new Set((held.error?.graphQLErrors ?? []).map((each) => JSON.stringify(each)));
  const graphQLErrors = [...(held.error?.graphQLErrors ?? []), ...(more.error?.graphQLErrors ?? []).filter((each) => !known.has(JSON.stringify(each)))];
  const networkError = more.error?.networkError ?? held.error?.networkError;
  const { from: _, patch: __, error: ___, ...numbers } = more;
  const result: SentResult = { ...numbers, at: sentAt, data: JSON.stringify(data), ...(more.state === 'open' ? { hasNext: true } : {}), ...(graphQLErrors.length || networkError ? { error: { graphQLErrors, ...(networkError ? { networkError } : {}) } } : {}) };
  return { ...base, result, fetchedAt: sentAt };
}

/** Characters that would end or change a script element, as JSON escapes them. */
const UNSAFE: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };

/**
 * The client of the tab's last mounted `<Hydrate>`, by tab, kept after every boundary of the
 * tab unmounted (a route without one): a boundary that mounts later under another client
 * (a Provider whose client the app swapped meanwhile) has a client that replaced it (see
 * `nameTab`). Held weakly: a client that is gone keeps nothing alive, and cannot be the new
 * one either. A tab's first boundary has nothing to compare with (a first load, a reload);
 * the page a back-forward cache restores keeps its clients.
 */
const lastBoundary = new Map<string, WeakRef<Client>>();

/** For tests: forgets which clients the tabs' boundaries had (a new page). */
export function forgetBoundaries(): void {
  lastBoundary.clear();
  mountedBoundaries.clear();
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
      'tactiql: the client under <Hydrate> serves more than one server render (it was made once, at module level), so what client ' +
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
 * Failed results are left out (the browser asks again), except for the errors of parts.
 * A first part (`stream: true`) goes in the script of the flush it arrived before, the rest
 * in the script ahead of the HTML it is rendered in.
 */
export function streamedScript(client: Client, tab?: string): string | undefined {
  const hydration = hydrations.get(client);
  // A client shared on purpose serves other requests too: what this render fetched cannot be told from theirs.
  if (!hydration || hydration.renders > 1 || hydration.shared) return undefined;
  const name = tab ?? hydration.tabs.values().next().value;
  if (name === undefined) return undefined;
  const results: Record<string, SentResult | Increment> = {};
  let any = false;
  for (const [key, fetched] of hydration.fetched) {
    const last = hydration.streamed.get(key);
    if (last === fetched) continue;
    const result = asSent(fetched);
    if (failsWhole(result)) continue;
    hydration.streamed.set(key, fetched);
    // After the response's first script, what it gained since (finding: a part per row of a
    // list would send the whole result again with each part).
    results[key] = (last && increment(asSent(last), result)) ?? result;
    any = true;
  }
  if (!any) return undefined;
  const json = JSON.stringify({ tab: name, sentAt: now(), request: hydration.request, ...(hydration.session !== undefined ? { session: hydration.session } : {}), results }).replace(/[<>&\u2028\u2029]/g, (character) => UNSAFE[character]!);
  // Once it ran, its element leaves the document: the results live in the list only, where a
  // client takes them (and deletes them), and the page's text never holds a visitor's data
  // after a sign-out without a full load.
  return `(globalThis[Symbol.for("tactiql.streamed")]??=[]).push(Object.assign(${json},{arrived:Date.now()}));var s=document.currentScript;s&&s.remove()`;
}
