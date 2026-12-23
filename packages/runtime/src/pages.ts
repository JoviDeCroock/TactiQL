/**
 * `startPages()`: one list read page by page, each page its own request. The compiler
 * turns the first callback into an operation and passes a function that computes a
 * page's variables from its page parameter; the runtime keeps every loaded page
 * subscribed, so the cache refreshes them, and hands out only lists that are
 * consistent: each page's parameter is what the second callback derives from the
 * page before it, and no page comes from a request sent before the request of a
 * page ahead of it.
 */
import { CombinedError, createRequest, stringifyVariables, type Client, type DocumentInput, type OperationContext, type OperationResult } from '@urql/core';
import { answerOf, cachelessFrom, cachePartial, carried, emptyFailure, fromNetwork, missedElsewhere, readCache, requestPolicyOf } from './client.ts';
import { pageError } from './parts.ts';
import { followParts, partsMissing, place } from './parts-slot.ts';
import { because, currentReason, sentWhenShown, refreshing as refreshingKey, requestOnItsWay, tagOf, watchRefreshing, type RequestTag } from './reasons.ts';
import { answeredSince, holdOnScreen, lastWrite, shownAgain } from './ledger.ts';
import { errorEntries, feedError, NO_ERRORS, queryError, type FeedError, type FeedFailure } from './errors.ts';
import { guardAs, markStale, sentVariables, unguarded } from './guard.ts';
import type { OperationArtifact, Pages, PagesOptions, PreviousPages, QueryErrorEntry } from './index.ts';
import * as optimism from './views.ts';
import { noteOf, type RouteNote } from './routes.ts';
import { now } from './clock.ts';
import { askedOwn, callDirectives, changedBy, directivesSeen, onDirectivesChange, valuesOfData, valuesSentBy, withDirectives, type DirectiveValues } from './directives.ts';

/** What compiled code passes for a page parameter: the page's variables, and the parameter with its default applied. */
export type PageVariables = (param: unknown) => readonly [Record<string, unknown>, unknown];
export type PageCallback = (query: unknown, param: unknown) => unknown;
export type NextCallback = (page: unknown, param: unknown) => unknown;

/**
 * The third argument of `startPages()`: the function that gives the parameter of the page
 * after one (`next`, a function alone meaning `{ next }`), or `{ previous }` for a feed read
 * toward its start (a chat opened at its newest message). One direction per feed.
 */
export type PagesThen = NextCallback | { readonly next?: NextCallback | undefined; readonly previous?: NextCallback | undefined };

/**
 * The chain function of a feed and its direction. A `{ previous }` feed is the same chain of
 * pages as a forward one (page one, then each page the function gives a parameter for), with
 * its output in list order: the pages it loaded later are earlier in the list, so they come
 * first in `pages`. Undefined when the argument is neither form.
 */
export function directionOf(then: unknown): { next: NextCallback; backward: boolean } | undefined {
  if (typeof then === 'function') return { next: then as NextCallback, backward: false };
  if (typeof then !== 'object' || then === null) return undefined;
  const { next, previous } = then as { next?: unknown; previous?: unknown };
  if (typeof next === 'function' && typeof previous === 'function') {
    throw new Error('tactiql: a feed pages one way for now: startPages() takes { next } or { previous }, not both. ' +
      'For a list read both ways from a cursor, start two feeds, one each way, and show them one after the other.');
  }
  if (typeof previous === 'function') return { next: previous as NextCallback, backward: true };
  if (typeof next === 'function') return { next: next as NextCallback, backward: false };
  return undefined;
}

type RequestPolicy = 'network-only' | 'cache-and-network';

declare const process: { env: { NODE_ENV?: string } };

/** What a feed whose first page comes with its parent passes: the parent's data it reads page one from. */
export interface PagesSource {
  value: unknown;
}

/** What `startPages` needs from the bindings it is part of. */
export interface PagesHost {
  useClient(entry: string): Client;
  useState<S>(initial: () => S): readonly [S, (update: (previous: S) => S) => void];
  useEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /** An effect that runs when React or Preact commits the render, before it paints (see `UrqlHooks.useLayoutEffect`). */
  useLayoutEffect(effect: () => () => void, deps: readonly unknown[]): void;
  /**
   * The result for a request, suspending (throwing a promise) until there is one. With the
   * artifact of an operation with parts (in the browser), its first payload is one.
   */
  awaitResult(client: Client, query: DocumentInput, variables: Record<string, unknown>, key: number, context: Partial<OperationContext>, parts?: OperationArtifact): OperationResult;
  /** A mounted call site received a result of the request itself: what `awaitResult` holds for it is let go. */
  release(client: Client, key: number): void;
  /**
   * Holds what `awaitResult` read for the request, without subscribing to it (a client without a
   * cache sends a request each time something subscribes): its latest result, and each later one.
   */
  held(client: Client, key: number, listener: (result: OperationResult) => void): { latest: OperationResult | undefined; stop(): void };
  /** Every piece of data handed out passes here. */
  handOut(data: unknown, artifact: OperationArtifact, variables: Record<string, unknown>): unknown;
  queryContext(client: Client, artifact: OperationArtifact): Partial<OperationContext>;
  toDocument(artifact: OperationArtifact): DocumentInput;
  /** Whether a request with these variables sends nothing (every root field is excluded). */
  skipped(artifact: OperationArtifact, variables: Record<string, unknown>): boolean;
  /** Whether data fetched with `before` has the shape of data fetched with `after`. */
  sameShape(artifact: OperationArtifact, before: Record<string, unknown>, after: Record<string, unknown>): boolean;
  /**
   * The errors of the query result a nested feed's parent object is part of, whose path is
   * inside the list `list` (a response key) of that object: page one's errors.
   */
  parentErrors(client: Client, object: object, list: string): { error: CombinedError; entries: readonly QueryErrorEntry[] } | undefined;
  /** Whether the object is part of data a query shows for its previous arguments (`keepPrevious`). */
  parentStale(client: Client, object: object): boolean;
  /** The `context.tactiql.id` of the operation whose answer a query rendered the object from. */
  parentTag(client: Client, object: object): number | undefined;
  /** React: whether this render hydrates the server's HTML (or runs on the server); a hook, called every render. */
  useHydrating?(): boolean;
}

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => ((resolve = done), (reject = fail)));
  return { promise, resolve, reject };
}

/** One page of a feed: its parameter, its request and what it last received. */
interface Page {
  param: unknown;
  variables: Record<string, unknown>;
  /**
   * The variables as the page's request sends them, copied when it is made (in
   * development): the development check compares what the page's callbacks read with
   * these, so an object changed in place while the page loads is not compared with itself.
   */
  checked: Record<string, unknown>;
  key: number;
  /** The latest result with data and without an error; undefined until the first. */
  good: OperationResult | undefined;
  /** When the request `good` came from was sent, on the feed clock. */
  sent: number;
  /** When the request running for this page was sent; undefined when none is. */
  running: number | undefined;
  /**
   * The last request for this page failed. The page keeps what it had (or, if it never
   * loaded, holds its place) and is asked again by `loadMore()` or `refetch(feed)`.
   */
  failed: CombinedError | undefined;
  /** When the subscription was opened: what a page's first result was sent at. */
  opened: number;
  subscription: { unsubscribe(): void } | undefined;
  /** Page one held on a client without a cache (see `open`): subscribed to once asked again. */
  held?: boolean;
  /** The page `loadMore()` asked for, until it is in or failed. */
  more: Deferred | undefined;
  /** What the first callback made of `good` (with any optimistic overlays applied: `data`), and with which callback. */
  memo?: { good: OperationResult; data: unknown; page: PageCallback; value: unknown };
  /** What the first callback made of `good` itself, while overlays change it: what the chain is decided by. */
  plain?: { good: OperationResult; page: PageCallback; value: unknown };
  /** What the first callback made of the page's data without the objects shown before it (see `distinct`), and of which. */
  distinct?: { data: unknown; removed: string; page: PageCallback; value: unknown };
  /**
   * The first page of a nested feed as its parent handed it over: `good.data` is the
   * parent's data under the path of the pages operation (see `rootFor`), and nothing is
   * sent for it until `refetch(feed)` asks for it through the pages operation.
   */
  given: boolean;
}

/** A list handed out: it is consistent, and stays on screen until the next consistent one. */
interface Shown {
  values: readonly unknown[];
  hasMore: boolean;
  /**
   * Per value, the page and result it was made of and the data it was made from (the
   * result's data with the optimistic overlays of the time). While the chain is not
   * consistent the list stays, but overlays that change are still applied to it.
   */
  sources: readonly Source[];
}

interface Source {
  page: Page;
  good: OperationResult;
  data: unknown;
  /** What the first callback made of `data`, before the objects shown earlier in the list were left out (see `distinct`). */
  raw: unknown;
}

/** The callbacks of the latest render that used a feed. */
interface Callbacks {
  variables: PageVariables;
  page: PageCallback;
  next: NextCallback;
}

/** A `refetch(feed)` running: every call while it runs shares it. */
interface Refresh extends Deferred {
  /** The clock when it started: the first page must come from a request sent since. */
  stamp: number;
  /**
   * The client's last write (a mutation sent or settled) when it started: its pages settle only
   * with answers to requests sent after it (see ledger.ts). A call after a later write
   * replaces it.
   */
  since: number;
  policy: RequestPolicy;
  error: CombinedError | undefined;
  /** Started by the feed itself, because its pages overlapped (see `checkOverlap`): `isStale` meanwhile. */
  overlap?: boolean;
  /**
   * A `refetch(feed)` waits on it (it started it, or joined one the feed started itself): a
   * failure rejects that call. Nobody waits on one the feed started itself: its failure
   * shows in `feed.error`, and `refetch(feed)` asks again.
   */
  asked?: boolean;
  /** Started by `pollInterval`: its requests say so; nobody waits on it either. */
  poll?: boolean;
}

/** The pages loaded since the first page, for one client, document and set of variables. Replaced when they change. */
interface Feed {
  client: Client;
  artifact: OperationArtifact;
  /** `stableUnder`: the fields of its items whose change does not move one (see refetch-rule.ts). */
  stableUnder?: readonly string[] | undefined;
  query: DocumentInput;
  context: Partial<OperationContext>;
  callbacks: Callbacks;
  pages: Page[];
  shown: Shown | undefined;
  /** `loadMore()` was called and the page after the last one is not requested yet. */
  wanted: Deferred | undefined;
  /** What failed last, and during what (see `FeedError`): `feed.error`, and what `feed.retry()` does again. */
  error: FeedError | undefined;
  refresh: Refresh | undefined;
  /** Requests whose last result had an error: urql caches one with partial data, so they are asked of the network next. */
  failedKeys: Set<number>;
  /** Why a render asked for page one, when it replaced a feed of other variables: its subscription says the same. */
  replaced?: Omit<RequestTag, 'id'>;
  /** Mounted: its pages are subscribed and it may send requests. */
  active: boolean;
  /**
   * False from the commit that removes or hides the feed's call site until one shows it again:
   * an ask again of its pages is kept back meanwhile (see `holdOnScreen`). Undefined for a feed
   * outside rendering (`api.live()`), which is always on screen.
   */
  onScreen?: boolean;
  /** Stops its registration for optimistic updates (see `watch`), while a committed render shows it. */
  unwatch?: () => void;
  /** Its `pollInterval`'s timer, while a committed render shows it with its data (see `poll`). */
  polling?: { site: Site; interval: number | undefined; stop: () => void };
  /** Its first page is excluded by its conditions: nothing is sent, and it has no pages. */
  skipped: boolean;
  /** `partial`: a page whose data came with errors shows it. */
  partial: boolean;
  settling: boolean;
  again: boolean;
  /**
   * What a callback threw while the feed settled outside rendering (a page arrived): the
   * development check of a stale argument, or a bug. The next render throws it to the
   * error boundary.
   */
  thrown: { error: unknown } | undefined;
  /** Set for a feed whose first page comes with its parent (`startPages(issue, (issue, after) => ...)`). */
  nested: Nested | undefined;
  /** Its pages overlapped and were asked for again: until they stop overlapping, they are not asked again (see `checkOverlap`). */
  overlapped: boolean;
  /** `loadMore()` asked a page that lost a row again (see `askRemoved`): the next page waits until no page is on its way. */
  gapped?: boolean;
  /**
   * An insert went into the page with this key (see `owe` in list-overlays.ts): the pages after
   * it are asked again once it has an answer to a request sent after the mutation was called (its
   * tag), whatever members it brings. Nothing asked them with their old parameters meanwhile.
   */
  owed?: { key: number; tag: number } | undefined;
  /** Development: the merged-pages warning was given (see `warnMergedPages`). */
  warnedMerged?: boolean;
  /**
   * A nested feed read again by the path its parent's query took (`via: 'path'`) whose page
   * one carries no note of that query (see routes.ts): what `loadMore()` and `refetch(feed)` fail with.
   */
  lost?: CombinedError | undefined;
  /** Its route led a later page to no entity, or to another one: `feed.error` says so until a refetch. */
  strayed?: boolean;
  /**
   * `{ previous }`: the chain runs toward the list's start. `pages` stays in load order (page
   * one first, the anchor); what is handed out is in list order, the last page loaded first.
   */
  backward: boolean;
  /**
   * Its operation has parts (`<Later>` in its rows, see parts.ts), in the browser: a page's first
   * load shows its first payload and each part as it comes; a page asked again shows what its
   * response brings once complete.
   */
  parts: boolean;
}

/** A feed whose first page is part of its parent's data; later pages are read through the pages operation. */
interface Nested {
  /** Response keys from the pages operation's root to the entity, and its key fields. */
  path: readonly string[];
  keys: readonly string[];
  type: string;
  via: string;
  /** The parent's data page one was last made of. */
  source: unknown;
  /** Page one's result for each object of the parent's data (without overlays), so that its memos hold across renders. */
  results: WeakMap<object, OperationResult>;
  /** Page one's data as the parent shows it now, overlays applied, for each such result (see `shownData`). */
  shown: WeakMap<OperationResult, unknown>;
  /** The data above the entity for each object the parent showed, so that it is the same object every time. */
  wrapped: WeakMap<object, unknown>;
  /** `via: 'path'`: what the parent's result noted on page one's object (see routes.ts). */
  note?: RouteNote | undefined;
}

/** State a `startPages()` call site keeps across renders. */
interface Site {
  mounted: boolean;
  /** The feed of the render committed last: what is on screen, and what `refetch` and `loadMore` act on. */
  feed: Feed | undefined;
  /** A feed rendered for other variables and not committed yet (a pending React transition). */
  draft: Feed | undefined;
  update(): void;
  loadMore(): Promise<void>;
  retry(): Promise<void>;
  last: Pages<unknown> | undefined;
  /** `keepPrevious`: the list on screen before the arguments changed, shown until the new first page is in. */
  previous: { client: Client; feed: Feed; shown: Shown; variables: Record<string, unknown>; error: FeedError | undefined } | undefined;
}

/** What a feed run outside rendering shows now (see `runPages`). */
export interface PagesView {
  /** The consistent list; undefined until the first page is in. */
  readonly values: readonly unknown[] | undefined;
  /** The chain goes on: a page after the last one loaded (`hasMore`), or for a `{ previous }` feed before the first one shown (`hasPrevious`). */
  readonly hasMore: boolean;
  /** `{ previous }`: `values` are in list order, and `hasMore` is `hasPrevious`. */
  readonly backward: boolean;
  /** A page `loadMore()` asked for is on its way, or the first page is. */
  readonly loading: boolean;
  readonly error: FeedError | undefined;
  /** The errors of the pages it shows (`partial`). */
  readonly errors: readonly QueryErrorEntry[];
  /** Its pages overlapped and are asked for again: what shows may change. */
  readonly stale: boolean;
  /** A page it shows is asked for again, not by `loadMore()` nor a poll: `isRefreshing(feed)`. */
  readonly refreshing: boolean;
}

/** A feed run outside rendering: `api.live()` of a feed definition (see `runPages`). */
export interface PagesRun {
  /** The key of its first page's request. */
  readonly key: number;
  read(): PagesView;
  loadMore(): Promise<void>;
  retry(): Promise<void>;
  refetch(policy: RequestPolicy): Promise<void>;
  /** `insert: { into: target }` and `remove: { from: target }` go to this feed. */
  adopt(target: object): void;
  /** Stops it for good: its pages are let go, and whoever waits on it is done. */
  stop(): void;
}

/** What `errorsOf`, `isStale` and `isRefreshing` say about a `Pages` object handed out. */
interface Handed {
  errors: readonly QueryErrorEntry[];
  stale: boolean;
  refreshing: boolean;
}

/**
 * `isRefreshing(feed)`: a page the list shows is asked for again (after a mutation, by
 * `refetch(feed)`, `cache-and-network`), and not by a poll. A page `loadMore()` asked for is
 * not one the list shows yet, and a feed whose list is of earlier arguments or `isStale` is not.
 */
const refreshingPages = (feed: Feed): boolean =>
  feed.pages.some((page) => !!page.good && !page.more && refreshingKey(feed.client, page.key));

/** Tells `told` whenever a request for one of the feed's pages goes out or is answered. */
const watchPages = (feed: Feed, told: () => void): (() => void) => {
  const stops = feed.pages.map((page) => watchRefreshing(feed.client, page.key, told));
  return () => stops.forEach((stop) => stop());
};

/**
 * Whether two page parameters are the same: `Object.is` for primitives, and by
 * structure for arrays and plain objects (a parameter like `{ offset, size }`).
 */
export function sameParam(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameParam((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function isPlain(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === Array.prototype || prototype === null;
}

const NO_ERROR = undefined;

/** The entity's key values, for messages: `{"id":"1"}`. */
const keyText = (nested: Nested, entity: unknown): string =>
  nested.keys.length && typeof entity === 'object' && entity !== null
    ? JSON.stringify(Object.fromEntries(nested.keys.map((key) => [key, (unguarded(entity) as Record<string, unknown>)[key]])))
    : '';

const viaText = (nested: Nested): string =>
  nested.via === 'node' ? 'through node(id:)' : nested.via === 'refetchFrom' ? 'through its refetchFrom'
    : nested.via === 'path' ? `through the path ${nested.note?.parent ?? 'its parent\'s query'} took to it` : `through Query.${nested.via.slice('config:'.length)}`;

const viaFix = (nested: Nested): string =>
  nested.via === 'path'
    ? `The path now leads elsewhere (another ${nested.type}, or none): refetch(feed) or a refetch of ${nested.note?.parent ?? 'the parent\'s query'} reads the list again from page one.`
    : nested.via === 'refetchFrom'
    ? `Make refetchFrom lead to the ${nested.type} the list belongs to: the one startPages() is given.`
    : nested.via === 'node'
      ? `The server's node(id:) must return the ${nested.type} with the id it is given.`
      : `The config's refetch: { ${nested.type}: '${nested.via.slice('config:'.length)}' } must name a field that returns the ${nested.type} its arguments identify.`;

/**
 * Whether two values read from data are the same data: what the page function made of
 * the parent's data before and after it changed identity (a refetch that brought the
 * same page). Query data is compared as the data it wraps.
 */
function sameData(a: unknown, b: unknown): boolean {
  a = unguarded(a);
  b = unguarded(b);
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** The key of a list item, by the key fields of its type: its own, or for a connection's edge its node's. */
/**
 * How many items at the end of an offset page its next page was asked for again: an offset
 * feed that asks for one more than it shows (`limit: 11`, next offset `offset + 10`) has the
 * extra one in both pages by design, which is no overlap.
 */
function lookahead(param: unknown, next: unknown, length: number): number {
  // (For a `{ previous }` feed these are the items at the start of the page: see `aheadOf`.)
  if (typeof param !== 'number' || typeof next !== 'number' || next <= param) return 0;
  return Math.max(0, Math.min(length, length - (next - param)));
}

/**
 * The items of a page its next page was asked for again (see `lookahead`): at the end of the
 * page, or for a `{ previous }` feed, whose next page comes before it in the list, at its start.
 */
function aheadOf<T>(items: readonly T[], count: number, backward: boolean): readonly T[] {
  if (!count) return [];
  return backward ? items.slice(0, count) : items.slice(items.length - count);
}

function itemKey(keys: Readonly<Record<string, readonly string[]>>, item: unknown): string | undefined {
  const own = keyOfObject(keys, item);
  if (own !== undefined || typeof item !== 'object' || item === null) return own;
  return keyOfObject(keys, (item as Record<string, unknown>).node);
}

function keyOfObject(keys: Readonly<Record<string, readonly string[]>>, object: unknown): string | undefined {
  if (typeof object !== 'object' || object === null) return undefined;
  const typename = (object as Record<string, unknown>).__typename;
  const names = typeof typename === 'string' ? keys[typename] : undefined;
  if (!names?.length) return undefined;
  const values = names.map((name) => (object as Record<string, unknown>)[name]);
  return values.some((value) => value == null) ? undefined : `${typename as string}:${JSON.stringify(values)}`;
}

/**
 * Where the lists a page's value holds lie in the page's data: the response keys to each
 * array (a connection's `edges`), outside lists. Found by identity: the value is the list,
 * or holds it (`{ list }`, `{ items, total }`, a tuple, two lists), or is made of its items
 * (`list.filter(...)`, `edges.map((edge) => edge.node)`); an object of the data in it
 * (`comments { rows next }`) stands for the lists it holds. When nothing is found so, the
 * lists the compiler saw the pages operation select (`artifact.lists`: keyed items, outside
 * lists) that the data has. Empty when the value has no list of the data.
 */
type Paths = readonly (readonly string[])[];
const locations = new WeakMap<object, { raw: unknown; compiled: Paths | undefined; paths: Paths }>();
const NO_PATHS: Paths = Object.freeze([]);
function locateAll(data: unknown, value: unknown, compiled?: Paths): Paths {
  if (typeof data !== 'object' || data === null) return NO_PATHS;
  const raw = unguarded(value);
  const known = locations.get(data);
  if (known && known.raw === raw && known.compiled === compiled) return known.paths;
  // The data's objects and arrays outside lists, and the items of its lists (an edge's node too), by identity.
  const nodes = new Map<unknown, string[]>();
  const items = new Map<unknown, string[]>();
  const queue: [unknown, string[]][] = [[data, []]];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [current, at] = next;
    if (nodes.has(current)) continue;
    nodes.set(current, at);
    if (Array.isArray(current)) {
      for (const item of current) {
        const object = unguarded(item);
        if (typeof object !== 'object' || object === null) continue;
        items.set(object, at);
        const node = unguarded((object as Record<string, unknown>).node);
        if (typeof node === 'object' && node !== null && !items.has(node)) items.set(node, at);
      }
    } else if (at.length < 8) {
      for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
        const object = unguarded(child);
        if (typeof object === 'object' && object !== null) queue.push([object, [...at, key]]);
      }
    }
  }
  const found: string[][] = [];
  const add = (path: string[]) => {
    if (Array.isArray(listAt(data, path)) && !found.some((other) => other.join('.') === path.join('.'))) found.push(path);
  };
  const seen = new Set<unknown>();
  const visit = (current: unknown, depth: number) => {
    const object = unguarded(current);
    if (typeof object !== 'object' || object === null || seen.has(object) || depth > 4) return;
    seen.add(object);
    const at = nodes.get(object);
    if (at) {
      // The data's own list, a connection of it, or an object of it that holds lists
      // (`comments { rows next }`): those, and nothing deeper.
      if (Array.isArray(object)) add(at);
      else if (Array.isArray(unguarded((object as Record<string, unknown>).edges))) add([...at, 'edges']);
      else {
        for (const [key, child] of Object.entries(object)) {
          const inner = unguarded(child);
          if (Array.isArray(inner)) add([...at, key]);
          else if (typeof inner === 'object' && inner !== null && Array.isArray(unguarded((inner as Record<string, unknown>).edges))) add([...at, key, 'edges']);
        }
      }
      return;
    }
    if (Array.isArray(object)) {
      // A list made of a list's items: that list.
      const first = object.map(unguarded).find((item) => typeof item === 'object' && item !== null);
      const source = first === undefined ? undefined : items.get(first);
      if (source) return add(source);
      for (const item of object) visit(item, depth + 1);
      return;
    }
    for (const child of Object.values(object)) visit(child, depth + 1);
  };
  visit(raw, 0);
  if (!found.length && compiled) for (const path of compiled) add([...path]);
  const paths = found.length ? found : NO_PATHS;
  locations.set(data, { raw, compiled, paths });
  return paths;
}

function listAt(data: unknown, path: readonly string[]): readonly unknown[] | undefined {
  let value = data;
  for (const key of path) value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  return Array.isArray(value) ? value : undefined;
}

/** The data with the items at `drop` left out of the list at `path`, copied along the way. */
function without(data: unknown, path: readonly string[], drop: ReadonlySet<number>): unknown {
  if (!path.length) return (data as readonly unknown[]).filter((_, index) => !drop.has(index));
  const [head, ...rest] = path;
  const object = data as Record<string, unknown>;
  return { ...object, [head!]: without(object[head!], rest, drop) };
}

/** The feed behind a `Pages` object handed out, for `insert: { into: feed }`: what each `createPages` knows. */
const feedLookups: ((pages: unknown) => optimism.FeedInfo | undefined)[] = [];
/** The mounted feeds that show the list whose first page has this key: what each `createPages` knows. */
const showingLookups: ((client: Client, first: number) => optimism.FeedInfo[])[] = [];
optimism.setFeedLookup(
  (pages) => {
    for (const lookup of feedLookups) {
      const found = lookup(pages);
      if (found) return found;
    }
    return undefined;
  },
  (client, first) => showingLookups.flatMap((lookup) => lookup(client, first)),
);

/**
 * A feed's callbacks whose every page is sent with the values of the config's operation directives
 * they were made with: the client's then, each argument of the call's `directives` option in their
 * place. Made per render: a loadMore() sends what the committed render showed page one in, and a
 * render after `api.setDirectives()` starts the feed over with the new values.
 */
function sendingDirectives(client: Client, artifact: OperationArtifact, callbacks: Callbacks, override?: DirectiveValues): Callbacks {
  if (!artifact.directives) return callbacks;
  const { variables } = callbacks;
  const sent = valuesSentBy(client, artifact, override);
  // What the variables carry already (a routed feed's: the values its parent was sent with) stays.
  return { ...callbacks, variables: (param) => { const [values, resolved] = variables(param); return [askedOwn({ ...withDirectives(values, artifact, sent), ...values }, override), resolved]; } };
}

export function createPages(host: PagesHost) {
  /** Which call site each `Pages` object handed out belongs to, for `refetch`. */
  const sites = new WeakMap<object, Site>();
  /** The list a feed shows now, as an insert's or a remove's destination. */
  const infoOf = (feed: Feed): optimism.FeedInfo | undefined => {
    if (!feed.shown) return undefined;
    const within = feed.nested?.path.join('.');
    const list = feed.nested && listKey(feed);
    const given = list ? givenPage(feed, list) : undefined;
    const owe = (key: number, tag: number) => void (feed.owed = { key, tag });
    return { owe, keys: feed.shown.sources.map((source) => source.page.key), hasMore: feed.shown.hasMore, ...(feed.backward ? { backward: true, appends: typeof feed.pages[0]?.param !== 'number' } : {}), ...(within ? { within } : {}), ...(list ? { list } : {}), ...(given ? { given } : {}) };
  };
  // The pages on screen now, which may be more than when the Pages object was handed out.
  feedLookups.push((pages) => {
    const site = typeof pages === 'object' && pages !== null ? sites.get(pages) : undefined;
    return site?.feed ? infoOf(site.feed) : undefined;
  });
  /** The feeds mounted now (see `watch`). */
  const mounted = new Set<Feed>();
  showingLookups.push((client, first) =>
    [...mounted].flatMap((feed) => {
      if (feed.client !== client || feed.shown?.sources[0]?.page.key !== first) return [];
      const info = infoOf(feed);
      return info ? [info] : [];
    }));

  /** Where the parent's query has the object page one of a nested feed without key fields came with. */
  const places = new WeakMap<object, optimism.Place>();

  /** Page one of a nested feed, when the parent handed it over: where an item inserted at its start goes. */
  const givenPage = (feed: Feed, list: string): optimism.GivenPage | undefined => {
    const nested = feed.nested!;
    const first = feed.shown?.sources[0]?.page;
    if (!first?.given || !first.good) return undefined;
    // The feed's own later pages read the same object again: the item is not theirs.
    const except = (key: number) => feed.pages.some((page) => !page.given && page.key === key);
    if (nested.via === 'root') return { parent: null, key: list, except };
    const entity = entityAt(nested, first.good.data);
    if (typeof entity !== 'object' || entity === null) return undefined;
    // Without key fields the parent's object is known only by where the parent's query has it:
    // for a derived route, where its result noted it (see routes.ts); otherwise, found where a view shows it.
    if (!nested.keys.length) {
      let place = nested.note ? { key: nested.note.key, path: nested.note.route.path } : places.get(entity);
      if (!place) {
        place = optimism.placeOf(feed.client, entity);
        if (place) places.set(entity, place);
      }
      return place && { parent: entity, key: list, place, except };
    }
    const typename = (entity as Record<string, unknown>).__typename;
    return { parent: entity, key: list, owner: { typename: typeof typename === 'string' ? typename : nested.type, keys: nested.keys }, except };
  };

  /**
   * The response key of a nested feed's list in its entity (`todoPages_6ff4bf27`): page one
   * is the parent's object, which may hold other lists. Undefined when the page function
   * returns something other than one field of the entity.
   */
  const listKey = (feed: Feed): string | undefined => {
    const first = feed.shown?.sources[0];
    if (!first) return undefined;
    const entity = entityAt(feed.nested!, first.good.data, true);
    if (typeof entity !== 'object' || entity === null) return undefined;
    return listField(feed, entity, first.page.param);
  };

  /**
   * Where a nested feed's list sits in its parent's data: the entity at the path of the pages
   * operation (`nested.path`) in a page's data (page one's is the parent's object wrapped
   * under that path, see `wrap`), and in that entity the field the page function reads (see
   * `listField`). The one place that walks the path; `raw` reads past the development guard.
   */
  const entityAt = (nested: Nested, data: unknown, raw = false): unknown => {
    let entity = raw ? unguarded(data) : data;
    for (const key of nested.path) {
      entity = typeof entity === 'object' && entity !== null ? (entity as Record<string, unknown>)[key] : undefined;
      if (raw) entity = unguarded(entity);
    }
    return entity;
  };

  /**
   * The field of a nested feed's entity that holds the list its page function returns, or
   * holds (`{ list: issue.comments }`): the first response key of the lists it locates there.
   */
  const listField = (feed: Feed, entity: object, param: unknown): string | undefined => {
    const value = feed.callbacks.page(entity, param);
    const fields = new Set(locateAll(entity, value).map((path) => path[0]!));
    if (fields.size === 1) return [...fields][0];
    // A field that is not a list (one object, a scalar): the one the value is.
    const raw = unguarded(value);
    return Object.keys(entity).find((key) => unguarded((entity as Record<string, unknown>)[key]) === raw);
  };
  const handed = new WeakMap<object, Handed>();
  /** What a `Pages` object handed out last said (`handed` is another name inside `startPages`). */
  const saidOf = (pages: Pages<unknown> | undefined) => (pages ? handed.get(pages) : undefined);

  /**
   * Orders requests: it advances with every result a page receives, so requests sent
   * together (urql refreshing every page after a mutation) share a time, and a request
   * sent after a page's result arrived has a later one.
   */
  let clock = 0;
  /** When the request a piece of data came from was sent: the cache hands the same data out again. */
  const sentAt = new WeakMap<object, number>();
  const stamp = (data: unknown, fallback: number): number => {
    if (typeof data !== 'object' || data === null) return fallback;
    const known = sentAt.get(data);
    if (known !== undefined) return known;
    sentAt.set(data, fallback);
    return fallback;
  };

  /**
   * What the page function gets for a page's data: the data handed out, or for a nested
   * feed the entity in it, which a page the parent handed over already is.
   */
  const input = (feed: Feed, page: Page, data: unknown): unknown => {
    // Page one's data is the parent's, unguarded for the overlays (see `resultFor`): guarded
    // again as the parent's data at that place, patched or not.
    if (page.given) {
      const nested = feed.nested!;
      return guardAs(entityOf(feed, nested, page, data), entityOf(feed, nested, page, page.good && (nested.shown.get(page.good) ?? page.good.data)));
    }
    // The objects the parts arrive on, for `<Later>` in the rows: retrying asks the page again.
    if (feed.parts) place(feed.client, page.key, feed.artifact, data, () => request(feed, page, 'network-only', RETRY), feed.partial, page.good);
    const handed = host.handOut(data, feed.artifact, page.checked);
    return feed.nested ? entityOf(feed, feed.nested, page, handed) : handed;
  };

  /** The entity a nested feed's page is read from; in development, checked to be the one the parent handed over. */
  const entityOf = (feed: Feed, nested: Nested, page: Page, data: unknown): unknown => {
    const value = entityAt(nested, data);
    // Through a derived route, each answer was checked as it came (see `strayed`): page one read
    // through the path is the entity the path leads to now, and the pages after it are its.
    if (page.given || nested.via === 'path') return value;
    const fix = viaFix(nested);
    if (value == null) {
      throw new Error(`tactiql: ${feed.artifact.name} found no ${nested.type} ${keyText(nested, nested.source)} ${viaText(nested)} for a later page ` +
        `of the list whose first page came with it, so the page cannot be read. ${fix}`);
    }
    if (process.env.NODE_ENV !== 'production' && nested.keys.length) {
      const read = (object: unknown, key: string) => (object as Record<string, unknown>)[key];
      if (nested.keys.some((key) => !Object.is(read(value, key), read(nested.source, key)))) {
        throw new Error(`tactiql: ${feed.artifact.name} read a later page from ${nested.type} ${keyText(nested, value)} ${viaText(nested)}, but the ` +
          `list's first page came with ${nested.type} ${keyText(nested, nested.source)}: its pages would be another ${nested.type}'s. ${fix}`);
      }
    }
    return value;
  };

  const valueOf = (feed: Feed, page: Page, callbacks: Callbacks): unknown => {
    const good = page.good!;
    // Optimistic overlays patch the page's data; the memo holds while the same ones apply.
    const data = shownData(feed, page, good);
    if (page.memo?.good === good && page.memo.data === data && page.memo.page === callbacks.page) return page.memo.value;
    const value = callbacks.page(input(feed, page, data), page.param);
    page.memo = { good, data, page: callbacks.page, value };
    return value;
  };

  /**
   * The page's value without optimistic overlays, which the second callback sees: the
   * server decides which pages a feed has, an overlay only changes what they show, so
   * taking it back (a failed mutation) never leaves a page missing.
   */
  const chainOf = (feed: Feed, page: Page, callbacks: Callbacks): unknown => {
    const value = valueOf(feed, page, callbacks);
    const good = page.good!;
    if (page.memo!.data === good.data) return value;
    if (page.plain?.good === good && page.plain.page === callbacks.page) return page.plain.value;
    const plain = callbacks.page(input(feed, page, good.data), page.param);
    page.plain = { good, page: callbacks.page, value: plain };
    return plain;
  };

  /**
   * Whether two results of a page are the same page as far as the pages after it go: the
   * same next parameter, and the same items in the same order (by their key fields; an
   * item without them as the same data at its place). Only the fields of items changed
   * (a normalized cache patching an object, an edit the server made): the pages after it
   * are still the ones it leads to. Read without optimistic overlays, like the chain.
   */
  const sameMembers = (feed: Feed, a: Page, b: Page, callbacks: Callbacks): boolean => {
    const chainA = chainOf(feed, a, callbacks);
    const chainB = chainOf(feed, b, callbacks);
    if (sameData(chainA, chainB)) return true;
    const keys = feed.artifact.keys;
    if (!keys || !sameParam(callbacks.next(chainA, a.param), callbacks.next(chainB, b.param))) return false;
    const itemsOf = (page: Page, chain: unknown) => {
      const paths = locateAll(page.good!.data, chain, feed.artifact.lists);
      return paths.length ? paths.flatMap((path) => listAt(page.good!.data, path) ?? []) : undefined;
    };
    const itemsA = itemsOf(a, chainA);
    const itemsB = itemsOf(b, chainB);
    if (!itemsA || !itemsB || itemsA.length !== itemsB.length) return false;
    return itemsA.every((item, index) => {
      const key = itemKey(keys, item);
      return key !== undefined ? key === itemKey(keys, itemsB[index]) : sameData(item, itemsB[index]);
    });
  };

  /**
   * Page one has new data, from where (see `reconcile`): `answer`, a result for its own
   * query key (its request, or the cache updating it); `handed`, a new object the parent
   * handed over in a render that committed; `render`, the parent's object in a render that
   * has not committed yet (what that render shows, see `handedOver`).
   */
  type Origin = 'answer' | 'handed' | 'render';

  /**
   * What happens to the pages after page one when page one has new data: `keep`, they are
   * still the ones it leads to (the same members, see `sameMembers`: only fields of its
   * items changed); `refresh`, they are older than it and asked for again, while the list
   * on screen stays until they are in. The one place that decides it, for every origin;
   * each caller applies the verdict to what it holds (a stamp, the feed, a render's list).
   * A page one handed over while its own request runs is not compared: that answer decides.
   */
  const reconcile = (feed: Feed, pageOne: Page, next: Page, origin: Origin, callbacks: Callbacks = feed.callbacks): 'keep' | 'refresh' => {
    if (origin !== 'answer' && pageOne.running !== undefined) return 'refresh';
    return sameMembers(feed, pageOne, next, callbacks) ? 'keep' : 'refresh';
  };

  /** Page one: the page nearest the feed's start, which a nested feed's parent hands over. */
  const isPageOne = (feed: Feed, page: Page): boolean => page === feed.pages[0];
  /** Whether the feed has pages after page one, which a change of page one may make older. */
  const hasLaterPages = (feed: Feed): boolean => feed.pages.length > 1;

  /** What `valueOf` made the page's value of, right after it did. */
  const sourceOf = (page: Page): Source => ({ page, good: page.good!, data: page.memo!.data, raw: page.memo!.value });

  /**
   * The values of a list of pages with each object shown once, at its first place: an
   * object a page before shows (or the same page, earlier) is left out of the list a page
   * reads, by the key fields of its type (`artifact.keys`; an edge by its node's). Objects
   * of types without key fields are shown as the server sent them.
   */
  const distinct = (feed: Feed, callbacks: Callbacks, sources: readonly Source[]): unknown[] => {
    const keys = feed.artifact.keys;
    const values = sources.map((source) => source.raw);
    if (!keys) return values;
    // Each list of the pages (by its place in the data) shows an object once.
    const seenIn = new Map<string, Set<string>>();
    sources.forEach(({ page, good, data, raw }, index) => {
      const drops: [readonly string[], number[]][] = [];
      for (const path of locateAll(data, raw, feed.artifact.lists)) {
        const items = listAt(data, path)!;
        let seen = seenIn.get(path.join('.'));
        if (!seen) seenIn.set(path.join('.'), (seen = new Set()));
        const drop: number[] = [];
        // The items the next page was asked for again (one more than shown) stay where both
        // have them. Which those are is the server's list's to say: an item an overlay
        // inserted or removed does not change how many the page was asked for.
        const server = listAt(good.data, path) ?? items;
        const count = lookahead(page.param, sources[index + 1]?.page.param, server.length);
        const ahead = new Set(aheadOf(server, count, feed.backward).map((item) => itemKey(keys, item)));
        items.forEach((item, at) => {
          const key = itemKey(keys, item);
          if (key === undefined) return;
          if (seen.has(key)) drop.push(at);
          else if (!count || !ahead.has(key)) seen.add(key);
        });
        if (drop.length) drops.push([path, drop]);
      }
      // Page one handed over by the parent is its parent's data: nothing before it.
      if (drops.length && !page.given) values[index] = distinctValue(feed, page, callbacks, data, drops);
    });
    return values;
  };

  /** The page's value made of its data without the items at `drop` of its list; the same while they are the same. */
  const distinctValue = (feed: Feed, page: Page, callbacks: Callbacks, data: unknown, drops: readonly (readonly [readonly string[], readonly number[]])[]): unknown => {
    const removed = drops.map(([path, drop]) => `${path.join('.')}:${drop.join(',')}`).join(';');
    const memo = page.distinct;
    if (memo && memo.data === data && memo.removed === removed && memo.page === callbacks.page) return memo.value;
    const kept = drops.reduce<unknown>((current, [path, drop]) => without(current, path, new Set(drop)), data);
    const value = callbacks.page(input(feed, page, kept), page.param);
    page.distinct = { data, removed, page: callbacks.page, value };
    return value;
  };

  /**
   * Whether the server's pages show an object twice: pages that overlap are of different
   * lists (the list changed between their requests). Only once every loaded page is in.
   */
  const overlapping = (feed: Feed): boolean => {
    const keys = feed.artifact.keys;
    if (!keys) return false;
    const seenIn = new Map<string, Set<string>>();
    for (const [index, page] of feed.pages.entries()) {
      if (!page.good) return false;
      const data = page.good.data;
      for (const path of locateAll(data, chainOf(feed, page, feed.callbacks), feed.artifact.lists)) {
        const items = listAt(data, path)!;
        let seen = seenIn.get(path.join('.'));
        if (!seen) seenIn.set(path.join('.'), (seen = new Set()));
        const own = new Set<string>();
        // The items the next page was asked for again (one more than shown) are not an overlap.
        const count = lookahead(page.param, feed.pages[index + 1]?.param, items.length);
        const ahead = new Set(aheadOf(items, count, feed.backward));
        for (const item of items) {
          const key = itemKey(keys, item);
          if (key === undefined) continue;
          if (seen.has(key)) return true;
          if (!ahead.has(item)) own.add(key);
        }
        for (const key of own) seen.add(key);
      }
    }
    return false;
  };

  /**
   * In development: a later page that came back holding every item of the first one, in
   * order, at its start (at its end for a `{ previous }` feed, whose later pages come before
   * page one in the list), is a page answered with more items than its own request could
   * return: a cache resolver that merges pages (Graphcache's `relayPagination()`) answers
   * each page's query with every page so far. Said once per feed.
   */
  const warnMergedPages = (feed: Feed) => {
    if (feed.warnedMerged) return;
    const keys = feed.artifact.keys!;
    const itemsOf = (page: Page) => {
      const data = page.good!.data;
      // The first list of the page: pages merged by a resolver are merged in each of its lists alike.
      const path = locateAll(data, chainOf(feed, page, feed.callbacks), feed.artifact.lists)[0];
      return (path ? listAt(data, path) ?? [] : []).map((item) => itemKey(keys, item));
    };
    const first = itemsOf(feed.pages[0]!);
    if (!first.length || first.includes(undefined)) return;
    const merged = feed.pages.slice(1).findIndex((page) => {
      const items = itemsOf(page);
      const offset = feed.backward ? items.length - first.length : 0;
      return items.length > first.length && first.every((key, index) => items[offset + index] === key);
    });
    if (merged < 0) return;
    feed.warnedMerged = true;
    console.warn(
      `tactiql: page ${merged + 2} of ${feed.artifact.name} came back with every item of page 1 at its ${feed.backward ? 'end' : 'start'}: more items than its own ` +
        'request could return. A cache resolver that merges pages (Graphcache\'s relayPagination()) answers each page with every ' +
        'page so far, and startPages() chains pages by their own cursors: remove that resolver from the field the feed reads.',
    );
  };

  /**
   * Pages that overlap ask for the loaded pages again, once: the list on screen shows each
   * object once meanwhile (`isStale(feed)` is true), and when the pages still overlap after
   * that, it stays so. A list that stops overlapping may ask again when it overlaps anew.
   */
  const checkOverlap = (feed: Feed) => {
    if (!feed.active || feed.refresh || !feed.artifact.keys) return;
    const now = consistent(feed, feed.callbacks);
    if (now?.values.length !== feed.pages.length) return;
    if (!overlapping(feed)) {
      feed.overlapped = false;
      return;
    }
    if (feed.overlapped) return;
    feed.overlapped = true;
    if (process.env.NODE_ENV !== 'production') warnMergedPages(feed);
    // The list is consistent as it is, each object once: it shows while the pages are asked for again.
    show(feed, now);
    const refresh: Refresh = { ...deferred(), stamp: ++clock, since: lastWrite(feed.client), policy: 'network-only', error: undefined, overlap: true };
    // Nobody waits on it: a failure shows in `feed.error`.
    refresh.promise.catch(() => {});
    feed.refresh = refresh;
    settleOutside(feed);
  };

  /**
   * The list on screen, while the chain is not consistent, with the optimistic overlays
   * as they are now: the same results, so the same pages and `hasMore`, but a value
   * whose overlays changed is made again from its result. The same list when none did.
   */
  const repatched = (feed: Feed, shown: Shown, callbacks: Callbacks): Shown => {
    let sources: Source[] | undefined;
    shown.sources.forEach((source, index) => {
      const { page, good } = source;
      const data = shownData(feed, page, good);
      if (data === source.data) return;
      sources ??= [...shown.sources];
      const raw = page.good === good && page.memo?.good === good && page.memo.data === data && page.memo.page === callbacks.page
        ? page.memo.value
        : callbacks.page(input(feed, page, data), page.param);
      sources[index] = { page, good, data, raw };
    });
    return sources ? listOf(feed, callbacks, sources, shown.hasMore) : shown;
  };

  /**
   * The list as the server rendered it: each page's result without the overlays over it. What a render that hydrates the
   * server's HTML hands out (see `startPages`); the same list when no overlay changes it.
   */
  const asServer = (feed: Feed, shown: Shown, callbacks: Callbacks): Shown => {
    if (shown.sources.every((source) => source.data === source.good.data)) return shown;
    const sources = shown.sources.map((source) =>
      source.data === source.good.data ? source : { ...source, data: source.good.data, raw: callbacks.page(input(feed, source.page, source.good.data), source.page.param) });
    return listOf(feed, callbacks, sources, shown.hasMore);
  };

  /** A list handed out, made of these sources: each object once (see `distinct`). */
  const listOf = (feed: Feed, callbacks: Callbacks, sources: Source[], hasMore: boolean): Shown =>
    ({ values: distinct(feed, callbacks, sources), hasMore, sources });

  const pageFor = (feed: Feed, param: unknown): Page => {
    const [variables, resolved] = feed.callbacks.variables(param);
    const { key } = createRequest(feed.query, variables);
    return {
      param: resolved,
      variables,
      checked: sentVariables(variables),
      key,
      good: undefined,
      sent: clock,
      running: undefined,
      failed: undefined,
      opened: clock,
      subscription: undefined,
      more: undefined,
      given: false,
    };
  };

  const close = (page: Page) => {
    page.subscription?.unsubscribe();
    page.subscription = undefined;
  };

  /** Pages from `from` on are no longer part of the feed. */
  const drop = (feed: Feed, from: number) => {
    for (const page of feed.pages.splice(from)) {
      close(page);
      page.more?.resolve();
    }
  };

  /**
   * Runs `start` with the operations it starts tagged as a page of the feed, for `why` (see
   * reasons.ts), or for what the caller is doing (a mount, a `refetch(feed)`).
   */
  type Why = Omit<RequestTag, 'id'>;
  /** A `<Later>` in a page's rows retrying: the page is asked again (`refetch: retry`). */
  const RETRY: Why = { reason: 'refetch', cause: { name: 'retry' } };
  /** Why a page `loadMore()` (or `loadPrevious()`) asked for is sent: `page`, with the direction of a `{ previous }` feed. */
  const pageWhy = (feed: Feed, param: unknown): Why =>
    ({ reason: 'page', cause: { name: feed.artifact.name, param, ...(feed.backward ? { direction: 'previous' as const } : {}) } });
  const asking = <T,>(feed: Feed, why: Why | undefined, start: () => T): T =>
    because({ ...(why ?? currentReason() ?? { reason: 'mount', cause: { name: feed.artifact.name } }), page: true }, start);

  /** Why the page at `index` is asked for again to keep the pages one list, after the page before it changed. */
  const consistency = (feed: Feed, index: number, rule: string): Why => {
    const before = feed.pages[index - 1];
    const after = before?.given ? givenBy(feed) : tagOf(before?.good?.operation)?.id;
    const refresh = feed.refresh;
    if (refresh?.poll) return { reason: 'refetch', cause: { name: 'poll' }, after };
    if (refresh && !refresh.overlap) return { reason: 'refetch', cause: { name: 'refetch' }, after };
    return { reason: 'consistency', cause: { name: feed.artifact.name, rule: refresh?.overlap ? 'overlap' : rule }, after };
  };

  /** The operation whose answer brought a nested feed's page one (its parent's). */
  const givenBy = (feed: Feed): number | undefined => {
    const original = feed.nested && optimism.unpatched(unguarded(feed.nested.source));
    return typeof original === 'object' && original !== null ? host.parentTag(feed.client, original) : undefined;
  };

  const open = (feed: Feed, page: Page, why?: Why) => {
    // A page the parent handed over is subscribed to only once it is asked for through the pages operation.
    if (page.subscription || !feed.active || page.given) return;
    // A page without data was asked for when it was made (the first page's request is sent
    // while rendering, before its subscription opens): a `refetch(feed)` started in between
    // must not take that request's answer for its own.
    if (!page.good) page.running ??= page.opened;
    page.opened = clock;
    // Page one of a feed that replaced one of other variables: subscribed to for the same reason it was asked.
    if (page === feed.pages[0]) why ??= feed.replaced;
    // What the cache has of a page in parts lacks a part, with no response of it ended: the network
    // is asked (`stale`, `parts`), as `startQuery` does (Graphcache's own ask of it is dropped).
    const missing = !page.good && feed.parts && partsMissing(feed.client, page.key, feed.artifact, readCache(feed.client, feed.query, page.variables, feed.context));
    if (missing) why ??= { reason: 'stale', cause: { name: 'parts' } };
    const again = feed.failedKeys.delete(page.key) || missing;
    // Without a cache urql sends a request each time something subscribes to it: page one, which
    // the first render received (`awaitResult`), would be asked again once its request ended. It
    // is held as a query's call site holds its result, and subscribed to once asked again (`request`).
    // A request of it on its way (a `<Later>` retried before this) is shared by subscribing.
    if (!again && page === feed.pages[0] && page.good && page.running === undefined && cachelessFrom(feed.client) && requestPolicyOf(feed.client, createRequest(feed.query, page.variables), feed.context.requestPolicy) === 'cache-first') {
      const heard = (answer: OperationResult) => {
        if (feed.active && feed.pages.includes(page) && page.held) receive(feed, page, answer);
      };
      const held = host.held(feed.client, page.key, heard);
      page.held = true;
      page.subscription = { unsubscribe: held.stop };
      if (held.latest && held.latest !== page.good) heard(held.latest);
      return;
    }
    asking(feed, why, () => subscribe(feed, page, again ? { ...feed.context, requestPolicy: 'network-only' as const } : feed.context));
  };

  const subscribe = (feed: Feed, page: Page, context: Partial<OperationContext>) => {
    const request = createRequest(feed.query, page.variables);
    // A page holds its key for as long as it is subscribed, on screen while its feed is (see `holdOnScreen`).
    const holding = holdOnScreen(feed.client, { get live() { return feed.onScreen !== false; }, request });
    const asked = feed.client.executeQuery(request, context).subscribe((answer) => {
      // Another reader's cache read that missed answers nothing this page asked (see `readCache`).
      if (missedElsewhere(answer, requestPolicyOf(feed.client, request, context.requestPolicy))) return;
      // A cache that kept the data of a result with errors hands them out again (see `carried`).
      const result = carried(feed.client, answer);
      // Late results of a page that was replaced, or of a feed that is no longer on screen.
      if (!feed.active || !feed.pages.includes(page)) return;
      receive(feed, page, result);
    });
    const subscription = {
      unsubscribe() {
        holding();
        asked.unsubscribe();
      },
    };
    // A cached result arrives while subscribing; the page may be gone by now.
    if (feed.active && feed.pages.includes(page)) page.subscription = subscription;
    else subscription.unsubscribe();
  };

  /** Sends a page's request again; its subscription receives the result. */
  const request = (feed: Feed, page: Page, requestPolicy: RequestPolicy, why?: Why) => {
    page.running ??= clock;
    asking(feed, why, () => {
      if (page.held && feed.parts) {
        // Held page one (see `open`) of a feed with parts: from now on its own subscription gets
        // what it asks, parts and all (a held page hears only of the parts `awaitResult` read).
        close(page);
        page.held = false;
        if (feed.active) subscribe(feed, page, { ...feed.context, requestPolicy });
        return;
      }
      // Held page one without parts stays held: the answer reaches it as every answer to its request
      // does (`onAnswer`), and no subscription of it outlives the feed. A subscription would: a call
      // site rendered before the feed's cleanup ran (Preact, after an unmount) would read its last
      // answer as if a cache had it, and ask nothing.
      if (page.given && !page.subscription) {
        // Page one of a nested feed, asked for through the pages operation (`refetch(feed)`):
        // from now on it shows what that request gets, until the parent hands over a newer one.
        if (feed.active) subscribe(feed, page, { ...feed.context, requestPolicy });
        return;
      }
      // The subscription gets the result too; urql shares a request that is in flight. A held page
      // hears of it as it reaches the runtime (`carried` tells `onAnswer`'s listeners).
      const sent = feed.client.query(feed.query, page.variables, { ...feed.context, requestPolicy }).toPromise();
      if (page.held) void sent.then((result) => void carried(feed.client, result), () => {});
    });
  };

  /**
   * A request for a page failed. Its failure surfaces in `feed.error`, and rejects a
   * running `refetch(feed)`: a failed page stops the chain until `loadMore()` or another
   * refetch asks for it, so the refetch could not complete otherwise. A page `loadMore()`
   * asked for again settles that call too (`deliver`), and the error shows in `feed.error`.
   */
  const fail = (feed: Feed, page: Page, failure: CombinedError, result: OperationResult) => {
    const error = queryError(feed.artifact, feed.query, failure);
    feed.failedKeys.add(page.key);
    const index = feed.pages.indexOf(page);
    if (!page.good && index >= (feed.shown?.values.length ?? 1)) {
      // A page that was never on screen: the feed ends before it, and `loadMore()` asks again.
      drop(feed, index);
    } else {
      // A page of the list on screen: that list stays, all of it, until the page is in.
      page.failed = error;
    }
    if (feed.refresh) feed.refresh.error ??= error;
    // A `refetch(feed)` waiting on it rejects with it instead; `feed.retry()` does again what failed.
    if (!feed.refresh?.asked || page.more) feed.error = feedError(feed.artifact, feed.query, error, duringOf(result, page));
  };

  /** What the feed was doing when a page's request failed: the reason the request carries (see `FeedFailure`). */
  const duringOf = (result: OperationResult, page: Page): FeedFailure => {
    const tag = tagOf(result.operation);
    if (!tag) return page.more ? 'page' : 'refetch';
    return tag.reason === 'refetch' && tag.cause?.name === 'poll' ? 'poll' : tag.reason;
  };

  const receive = (feed: Feed, page: Page, received: OperationResult) => {
    // Under `cache-only`, what a cache has of the page in part is not in the cache.
    // A response with neither data nor errors failed: asked again only when someone asks.
    // An empty answer the overlays ask again (a normalized cache lost a response that came
    // after a mutation's): the page waits for that request, as for a stale result.
    if (optimism.reasking(received)) {
      page.running ??= clock;
      return;
    }
    const result = emptyFailure(feed.partial ? received : answerOf(received));
    // What a cache has of the page in part is not its answer, unless the feed shows partial
    // data (see `cachePartial`): the request for the rest is on its way, as for a stale result.
    if (result.stale || (!feed.partial && cachePartial(result) && result.operation.context.requestPolicy !== 'cache-only')) {
      // Optimistic overlays let go by which request a result answers, so they see each one.
      optimism.received(feed.client, page.key, result);
      // urql hands out what a page has again, marked stale, when a request for it is
      // sent: a refetch, or the cache refreshing it after a mutation.
      page.running ??= clock;
      return;
    }
    // A page asked again whose response comes in parts shows it once complete: only a page's
    // first load shows its first payload and each part as it comes. A page the first render was
    // given (see `awaitResult`) is that first load, unless it was given restored data (stale: its
    // refresh is on its way, see `restoredBySsr`), whose refresh is a page asked again.
    if (result.hasNext && page.good && !page.good.hasNext && (!page.given || !!page.good.stale)) {
      page.running ??= clock;
      return;
    }
    // Whether it answers a request sent for the page, rather than handing out what the page has
    // again. Read from the cache, it answers only the opening read of a page without data: a
    // page that has some was sent for no earlier than what the cache holds (Graphcache hands
    // out the same data as a new object when the subscription opens, after a `refetch(feed)`
    // started), and the request running for it is still on its way.
    // An answer to a request sent before the client's last write as of the running refresh
    // is not the refresh's (see ledger.ts): the page waits for the request the refresh sent,
    // or, when none is on its way, it is behind the refresh and asked again.
    const refresh = feed.refresh;
    const older = !!refresh && fromNetwork(result) && !answeredSince(feed.client, result, refresh.since);
    const answers = page.running !== undefined && (!page.good || fromNetwork(result)) && !(older && page.running >= refresh!.stamp);
    let sent = answers ? page.running! : page.good ? page.sent : page.opened;
    if (older) sent = Math.min(sent, refresh!.stamp - 1);
    if (answers) page.running = undefined;
    clock++;
    if (isPageOne(feed, page)) host.release(feed.client, page.key);
    // The errors a page's parts brought are its rows' `<Later>`'s to show (see parts.ts), not the page's.
    const error = feed.parts ? pageError(result.error) : result.error;
    // The answer an insert waited for (see `Feed.owed`): the pages after it are older than it. Stamped
    // on the data, as `moved` stamps it, so another feed with the same pages counts it the same.
    const owing = !error && result.data != null && owedBy(feed, page, tagOf(result.operation)?.id);
    // Through a derived route: the path may lead to no entity now, or to another one.
    const astray = result.data != null && (!error || feed.partial) ? strayed(feed, page, result.data) : undefined;
    if (astray) {
      // The pages stay; the error says why until a refetch of the feed or of the parent.
      feed.strayed = true;
      fail(feed, page, astray, result);
    } else if (error && feed.partial && result.data != null) {
      // `partial`: data that came with errors is what the page shows.
      if (page.good?.data !== result.data) {
        page.good = result;
        page.given = false;
        page.sent = stamp(result.data, sent);
      }
      page.failed = undefined;
    } else if (error && (answers || !page.good || result.data !== page.good.data)) {
      // A result with an error never replaces what a page has, and never adds a page,
      // whatever data comes with it: an exchange may hand the page's own data back.
      fail(feed, page, error, result);
    } else if (page.good && result.data === page.good.data) {
      // The same result again, from the cache (a partially failed first page included).
      page.failed = undefined;
      if (owing) sentAt.set(result.data as object, (page.sent = Math.max(page.sent, clock)));
    } else if (result.data != null) {
      // Page one as it was, for `reconcile`: a `refetch(feed)` asks for every page anyway.
      const before = page.good && isPageOne(feed, page) && hasLaterPages(feed) && !feed.refresh ? { ...page, memo: undefined, plain: undefined } : undefined;
      page.good = result;
      page.given = false;
      page.sent = stamp(result.data, owing ? Math.max(sent, clock) : moved(feed, before, page, sent));
      page.failed = undefined;
    }
    // Optimistic overlays let go by which request a result answers, so they see each one; once
    // the page has it, so that they stay over the list on screen while that holds it back.
    optimism.received(feed.client, page.key, result);
    settleOutside(feed);
    site(feed)?.update();
  };

  /**
   * A page's answer through a derived route (`via: 'path'`) that does not lead to page one's
   * entity: no entity at the path now (a nullable step came back null), or, for a later page,
   * one whose key fields differ from page one's (`viewer.currentProject` is another project
   * now). Checked in production too: nothing else tells a moved relation from the same one.
   * Page one read through the path (`refetch(feed)`) is the entity the path leads to now. An
   * entity without key fields cannot be told apart: a new page-one object restarts the pages
   * after it, as for any feed.
   */
  const strayed = (feed: Feed, page: Page, data: unknown): CombinedError | undefined => {
    const nested = feed.nested;
    if (nested?.via !== 'path') return undefined;
    const entity = entityAt(nested, data, true);
    const parent = nested.note?.parent ?? "the parent's query";
    const fix = `The pages it has stay; refetch(feed) or a refetch of ${parent} reads the list again from page one.`;
    if (typeof entity !== 'object' || entity === null) {
      return new CombinedError({ networkError: new Error(
        `tactiql: ${feed.artifact.name} asked for a later page through the path ${parent} took to its ${nested.type}, and that path leads ` +
          `to no ${nested.type} now. ${fix}`) });
    }
    const first = feed.pages[0]!;
    const source = isPageOne(feed, page) || !first.good ? undefined : (entityAt(nested, first.good.data, true) as Record<string, unknown> | null);
    const read = (object: unknown, key: string) => (object as Record<string, unknown>)[key];
    if (nested.keys.length && source && nested.keys.some((key) => !Object.is(read(entity, key), read(source, key)))) {
      return new CombinedError({ networkError: new Error(
        `tactiql: ${feed.artifact.name} asked for a later page through the path ${parent} took to its ${nested.type}, and that path leads ` +
          `to ${nested.type} ${keyText(nested, entity)} now, not to ${keyText(nested, source)}, whose list's first page it has: its pages would ` +
          `be another ${nested.type}'s. ${fix}`) });
    }
    return undefined;
  };

  /**
   * Whether this data of the page is the answer an insert into it waited for (see `Feed.owed`):
   * from a request sent after the insert's result, or one no tag tells the time of. Lets the mark go.
   */
  const owedBy = (feed: Feed, page: Page, tag: number | undefined): boolean => {
    if (feed.owed?.key !== page.key || (tag !== undefined && tag <= feed.owed.tag)) return false;
    feed.owed = undefined;
    return true;
  };

  /**
   * When page one's new data counts as sent, for the pages after it (see `reconcile`): kept,
   * as old as before (they stay); refreshed, as new as now (they are older, and asked for
   * again). A cache update that changed its members (a normalized cache adding or removing
   * an item) refreshes them; one that answers a request with the same members keeps them.
   */
  const moved = (feed: Feed, before: Page | undefined, page: Page, sent: number): number => {
    if (!before) return sent;
    let verdict: 'keep' | 'refresh';
    try {
      verdict = reconcile(feed, before, page, 'answer');
    } catch {
      // A callback that throws: the next settle throws it where it is caught.
      return sent;
    }
    return verdict === 'keep' ? Math.min(sent, before.sent) : Math.max(sent, clock);
  };

  /**
   * Keeps the chain of pages consistent after something arrived: each page's
   * parameter must be what the second callback derives from the page before it, and
   * each page must come from a request sent no earlier than the page before it (an
   * older one may predate a change that moved items across the boundary). Such a page
   * is requested again; a page whose parameter changed is replaced; pages after one
   * that says there are no more are dropped. Requests the page after the last when
   * `loadMore()` asked for it.
   */
  const settle = (feed: Feed) => {
    if (!feed.active) return;
    if (feed.settling) {
      feed.again = true;
      return;
    }
    feed.settling = true;
    try {
      do {
        feed.again = false;
        step(feed);
      } while (feed.again);
    } finally {
      feed.settling = false;
    }
    deliver(feed);
    checkRefresh(feed);
    checkOverlap(feed);
  };

  /**
   * `settle` where nothing would catch what a callback throws (a result arriving, an
   * effect, `loadMore`, `refetch`): the feed keeps the error for its next render, which
   * throws it to the error boundary, and whoever waits on it is done.
   */
  const settleOutside = (feed: Feed) => {
    try {
      settle(feed);
    } catch (error) {
      feed.settling = false;
      feed.thrown ??= { error };
      feed.wanted?.resolve();
      feed.wanted = undefined;
      for (const page of feed.pages) {
        page.more?.resolve();
        page.more = undefined;
      }
      feed.refresh?.reject(error);
      feed.refresh = undefined;
      const owner = site(feed);
      if (owner?.mounted) owner.update();
    }
  };

  /**
   * Settles the `loadMore()` calls whose page can be shown now: it is part of the
   * consistent list. A page that arrived while the pages before it are being refetched
   * waits for them; one that failed, or that waits behind a page that failed (which only
   * `loadMore()` or `refetch(feed)` asks for again), is done.
   */
  const deliver = (feed: Feed) => {
    const failed = feed.pages.some((page) => page.failed);
    if (feed.wanted && failed) {
      // The page after the last waits behind a page that failed, which only the next
      // `loadMore()` asks for again: this one is done.
      feed.wanted.resolve();
      feed.wanted = undefined;
    }
    if (!feed.pages.some((page) => page.more)) return;
    const shown = consistent(feed, feed.callbacks)?.values.length ?? 0;
    let blocked = false;
    feed.pages.forEach((page, index) => {
      blocked ||= !!page.failed;
      const more = page.more;
      if (!more || (!blocked && index >= shown)) return;
      page.more = undefined;
      more.resolve();
    });
  };

  const step = (feed: Feed) => {
    const { pages, callbacks, refresh } = feed;
    const policy: RequestPolicy = refresh ? refresh.policy : 'network-only';
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!;
      // A failed page waits for `loadMore()` or `refetch(feed)`; the list on screen stays.
      if (page.failed) return;
      if (!page.good) {
        if (page.running === undefined) request(feed, page, policy, page.more ? pageWhy(feed, page.param) : consistency(feed, index, 'order'));
        return; // the rest is checked once this page is in
      }
      const before = pages[index - 1];
      const behind = before ? page.sent < before.sent : !!refresh && page.sent < refresh.stamp;
      if (behind && page.running === undefined) {
        request(feed, page, policy, before ? consistency(feed, index, index === 1 ? 'page one changed' : 'order') : refresh?.overlap ? consistency(feed, index, 'overlap') : undefined);
        return;
      }
      const param = callbacks.next(chainOf(feed, page, callbacks), page.param);
      const following = pages[index + 1];
      if (!following) {
        const wanted = feed.wanted;
        if (!wanted) return;
        // Its offset counts from pages asked again after a removal: once they are in, or it would be asked twice.
        if (feed.gapped && pages.some((each) => each.running !== undefined)) return;
        feed.gapped = undefined;
        feed.wanted = undefined;
        if (param == null) return wanted.resolve();
        // Appended now even when this page is being refreshed: if the refresh moves the
        // boundary the new page is replaced, and otherwise requested again once it is behind.
        const added = pageFor(feed, param);
        added.more = wanted;
        pages.push(added);
        open(feed, added, { ...pageWhy(feed, param), after: tagOf(page.good.operation)?.id });
        return;
      }
      // What a page being refreshed says about the next one waits for the refresh.
      if (page.running !== undefined) continue;
      if (param == null) return drop(feed, index + 1);
      if (!sameParam(param, following.param)) {
        const replacement = pageFor(feed, param);
        replacement.more = following.more;
        close(following);
        pages[index + 1] = replacement;
        open(feed, replacement, consistency(feed, index + 1, 'next parameter changed'));
        return;
      }
    }
  };

  /**
   * The list as it is now, when it is consistent with these callbacks: every page in,
   * none being refreshed or failed, none older than the page before it, and each
   * page's parameter derived from the one before. A page that says there are no more
   * ends the list there.
   */
  const consistent = (feed: Feed, callbacks: Callbacks, first?: Page): Shown | undefined => {
    const sources: Source[] = [];
    // A nested feed's page one as a render would have it (see `handedOver`).
    const pages = first ? [first, ...feed.pages.slice(1)] : feed.pages;
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index]!;
      if (!page.good || page.running !== undefined || page.failed) return undefined;
      const before = pages[index - 1];
      if (before && page.sent < before.sent) return undefined;
      valueOf(feed, page, callbacks);
      sources.push(sourceOf(page));
      const param = callbacks.next(chainOf(feed, page, callbacks), page.param);
      const following = pages[index + 1];
      if (param == null) return listOf(feed, callbacks, sources, false);
      if (!following) return listOf(feed, callbacks, sources, true);
      if (!sameParam(param, following.param)) return undefined;
    }
    return undefined;
  };

  /** Settles a running `refetch(feed)`: it failed, or the whole chain is in again since it started. */
  const checkRefresh = (feed: Feed) => {
    const refresh = feed.refresh;
    if (!refresh) return;
    if (refresh.error) {
      feed.refresh = undefined;
      refresh.reject(refresh.error);
      return;
    }
    const first = feed.pages[0];
    if (!first?.good || first.sent < refresh.stamp) return;
    if (consistent(feed, feed.callbacks)?.values.length !== feed.pages.length) return;
    feed.refresh = undefined;
    refresh.resolve();
  };

  /** Which site a feed belongs to, for re-rendering it. */
  const owners = new WeakMap<Feed, Site>();
  const site = (feed: Feed) => owners.get(feed);

  /**
   * Page one of a nested feed, as the parent hands it over: its data under the path of
   * the pages operation (`{ node: issue }`), so that it is read, patched by optimistic
   * values and inserted into like the pages that operation brings. One per object.
   */
  const resultFor = (feed: Feed, nested: Nested, source: unknown): OperationResult => {
    // The parent hands over its data with its overlays applied (and, in development,
    // guarded): the result is the response data under them, and what the parent shows is
    // kept next to it. The overlays of page one are the parent's query's.
    const shown = unguarded(source);
    const original = optimism.unpatched(shown);
    let result = typeof original === 'object' && original !== null ? nested.results.get(original) : undefined;
    if (!result) {
      // The errors of the parent's result inside the list are page one's.
      const failed = givenFailure(feed, original);
      result = { data: wrap(nested, original), error: failed?.error, stale: false, hasNext: false } as unknown as OperationResult;
      if (failed) givenErrors.set(result, failed.entries);
      if (typeof original === 'object' && original !== null) nested.results.set(original, result);
    }
    nested.shown.set(result, wrap(nested, shown));
    return result;
  };

  /** Page one's errors as the parent's query reports them (by its field names), by result. */
  const givenErrors = new WeakMap<OperationResult, readonly QueryErrorEntry[]>();

  /** The errors of the parent's result inside the list page one is, of the object page one comes with. */
  const givenFailure = (feed: Feed, entity: unknown) => {
    if (typeof entity !== 'object' || entity === null) return undefined;
    const list = listField(feed, entity, feed.callbacks.variables(undefined)[1]);
    return list === undefined ? undefined : host.parentErrors(feed.client, entity, list);
  };

  /** The parent's object under the path of the pages operation, the same object for the same one. */
  const wrap = (nested: Nested, entity: unknown): unknown => {
    if (!nested.path.length) return entity;
    const known = typeof entity === 'object' && entity !== null ? nested.wrapped.get(entity) : undefined;
    if (known) return known;
    let data: unknown = entity;
    for (const key of [...nested.path].reverse()) data = { [key]: data };
    if (typeof entity === 'object' && entity !== null) nested.wrapped.set(entity, data);
    return data;
  };

  /**
   * The data a page shows: its result with the overlays that apply to its query key; page
   * one handed over by the parent, as the parent shows it (the parent applied them).
   */
  const shownData = (feed: Feed, page: Page, good: OperationResult): unknown =>
    page.given && feed.nested
      ? (feed.nested.shown.get(good) ?? good.data)
      : optimism.patch(feed.client, page.key, good.data, feed.artifact.nullable);

  /**
   * The parent handed over a new object for page one (a commit renders it): page one
   * refreshed now. The pages after it are asked again (their parameters computed anew)
   * and the list on screen stays until they are in. When it has the same members (only
   * fields of its items changed, see `sameMembers`), nothing moved: the page takes the new
   * object and the chain stays.
   */
  const adopt = (feed: Feed, source: unknown) => {
    const nested = feed.nested;
    if (!nested || nested.source === source) return;
    nested.source = source;
    if (feed.strayed) {
      // The parent read its entity again: the pages its route failed to reach are asked again.
      feed.strayed = false;
      feed.error = NO_ERROR;
      for (const later of feed.pages) {
        if (!later.failed) continue;
        later.failed = undefined;
        later.sent = -1;
      }
    }
    const page = feed.pages[0]!;
    const fresh = resultFor(feed, nested, source);
    // The same response data with the parent's overlays as they are now: the render showed it.
    if (page.given && page.good === fresh) return;
    const view = viewOf(feed, page, fresh);
    const verdict = owedBy(feed, page, givenBy(feed)) ? 'refresh' : reconcile(feed, page, view, 'handed');
    close(page);
    if (verdict === 'keep') {
      // The same members in another object (a normalized cache hands the parent what
      // `refetch(feed)` brought for page one, or patched an item's field; a parent refetch
      // that brought the same items): the chain stays as it is.
      page.given = true;
      page.good = fresh;
      page.memo = view.memo;
      page.plain = view.plain;
      settleOutside(feed);
      site(feed)?.update();
      return;
    }
    page.given = true;
    page.good = fresh;
    page.memo = view.memo;
    page.plain = view.plain;
    page.sent = ++clock;
    page.running = undefined;
    page.failed = undefined;
    settleOutside(feed);
  };

  /** Page one as it would be with another result, for a render before the feed adopts it. */
  const views = new WeakMap<OperationResult, Page>();
  const viewOf = (_feed: Feed, page: Page, good: OperationResult): Page => {
    let view = views.get(good);
    if (!view || view.key !== page.key) views.set(good, (view = { ...page, given: true, good, memo: undefined, plain: undefined, subscription: undefined, more: undefined }));
    view.param = page.param;
    return view;
  };

  const startFeed = (client: Client, artifact: OperationArtifact, query: DocumentInput, callbacks: Callbacks, partial: boolean, backward: boolean, source?: PagesSource): Feed => {
    const feed: Feed = {
      client,
      artifact,
      query,
      context: host.queryContext(client, artifact),
      callbacks,
      pages: [],
      shown: undefined,
      wanted: undefined,
      error: NO_ERROR,
      refresh: undefined,
      failedKeys: new Set(),
      active: false,
      skipped: false,
      partial,
      settling: false,
      again: false,
      thrown: undefined,
      overlapped: false,
      backward,
      parts: !!artifact.parts?.length && typeof window !== 'undefined',
      nested: artifact.feed && source ? { ...artifact.feed, source: source.value, results: new WeakMap(), shown: new WeakMap(), wrapped: new WeakMap() } : undefined,
    };
    // Followed before its first request is sent, so that request's first payload is seen.
    if (feed.parts) followParts(client);
    const first = pageFor(feed, undefined);
    feed.pages.push(first);
    if (feed.nested) {
      // Page one is the parent's: in, with nothing sent for it.
      first.given = true;
      first.good = resultFor(feed, feed.nested, source!.value);
      return feed;
    }
    feed.skipped = host.skipped(artifact, first.variables);
    return feed;
  };

  /** Whether a feed was loaded with the variables these callbacks ask for. */
  const matches = (feed: Feed | undefined, client: Client, query: DocumentInput, callbacks: Callbacks, backward: boolean): feed is Feed => {
    if (!feed || feed.client !== client || feed.query !== query || feed.backward !== backward) return false;
    const [first, ...rest] = feed.pages;
    const [variables, param] = callbacks.variables(undefined);
    if (!first || createRequest(query, variables).key !== first.key || !sameParam(param, first.param)) return false;
    return rest.every((page) => createRequest(query, callbacks.variables(page.param)[0]).key === page.key);
  };

  /**
   * The list on screen is now this one: overlays held over the pages it held back (see
   * `holds` in `watch`) are reviewed against the results it shows now.
   */
  const show = (feed: Feed, shown: Shown) => {
    const before = feed.shown;
    feed.shown = shown;
    if (before === shown || !before?.sources.some((source) => source.page.good !== source.good)) return;
    optimism.displayed(feed.client, shown.sources.flatMap((source) => (source.page.given || source.good !== source.page.good ? [] : [[source.page.key, source.good.data] as const])));
  };

  /** Registers a mounted feed for optimistic updates. */
  const watch = (feed: Feed) => {
    mounted.add(feed);
    const stop = optimism.watch(feed.client, {
      typenames: feed.artifact.typenames,
      // What a mutation's result must carry for the pages not to be asked again (see refetch-rule.ts).
      places: feed.artifact,
      stableUnder: () => feed.stableUnder,
      // Page one handed over by the parent is the parent query's to show, patch and refresh.
      // The list of the previous arguments shown meanwhile (`keepPrevious`) is on screen too.
      shown: () => [
        ...feed.pages.flatMap((page) => (page.good && !page.given ? [[page.key, page.good.data] as const] : [])),
        ...(keptFor(feed)?.shown.sources.flatMap((source) => (source.page.given ? [] : [[source.page.key, source.good.data] as const])) ?? []),
      ],
      loading: (key) => feed.pages.some((page) => page.key === key && (!page.good || page.running !== undefined)),
      // A later page on its way (`loadMore()`): its answer may predate a mutation that settles
      // meanwhile, whose patch then holds it too (it shows nothing of the feed yet).
      replacing: () => feed.pages.flatMap((page) => (!page.good && !page.given ? [page.key] : [])),
      // A page's new result waits until the chain is consistent: the list on screen shows the one before.
      holds: (key) => !!feed.shown?.sources.some((source) => source.page.key === key && !source.page.given && source.good !== source.page.good),
      changed: () => {
        const owner = site(feed);
        const kept = keptFor(feed);
        if (owner?.feed !== feed || !(patchedAnew(feed) || kept?.shown.sources.some((source) => shownData(kept.feed, source.page, source.good) !== source.data))) return;
        // What the pages show changed, not which results they hold: the chain stays as it is.
        settleOutside(feed);
        owner.update();
      },
      reexecute: (key) => {
        const page = feed.pages.find((candidate) => candidate.key === key);
        if (!page || !feed.active) return false;
        // Page one handed over by the parent is the parent's query's to refresh: it is a view
        // of its own, and its new data hands over a new page one (see `adopt`).
        if (page.given) return true;
        request(feed, page, 'network-only', currentReason() ?? { reason: 'stale', cause: { name: 'patch' } });
        return true;
      },
    });
    return () => {
      stop();
      mounted.delete(feed);
    };
  };

  /** The list of the previous arguments the feed's call site shows while its first page loads (`keepPrevious`). */
  const keptFor = (feed: Feed) => {
    const owner = site(feed);
    return owner?.feed === feed || owner?.draft === feed ? owner.previous : undefined;
  };

  /** Whether the overlays now patch a page's data, or a result on screen, differently than when it was handed out. */
  const patchedAnew = (feed: Feed): boolean =>
    feed.pages.some((page) => page.good && page.memo && shownData(feed, page, page.good) !== page.memo.data) ||
    !!feed.shown?.sources.some((source) => shownData(feed, source.page, source.good) !== source.data);

  const activate = (feed: Feed) => {
    // A skipped feed sends nothing; another one starts when the arguments change.
    if (feed.skipped) return;
    feed.active = true;
    for (const page of feed.pages) open(feed, page);
    settleOutside(feed);
  };

  const deactivate = (feed: Feed) => {
    feed.active = false;
    feed.gapped = undefined;
    for (const page of feed.pages) close(page);
    // Unmounted, or the feed started over: whoever waits on it is done.
    feed.wanted?.resolve();
    feed.wanted = undefined;
    for (const page of feed.pages) {
      page.more?.resolve();
      page.more = undefined;
      page.running = undefined;
    }
    feed.refresh?.resolve();
    feed.refresh = undefined;
  };

  const loadMore = (site: Site): Promise<void> => {
    const feed = site.feed;
    if (!feed) return Promise.resolve();
    if (feed.lost) {
      // No route to read later pages by (see `routeOf`): the feed says so, and sends nothing.
      const lost = feedError(feed.artifact, feed.query, feed.lost, 'page');
      if (feed.shown?.hasMore && feed.error !== lost) {
        feed.error = lost;
        site.update();
      }
      return Promise.resolve();
    }
    const pending = feed.wanted ?? feed.pages.find((page) => page.more)?.more;
    if (pending) return pending.promise;
    const wanted = deferred();
    if (askFailed(feed, wanted, (page) => pageWhy(feed, page.param))) {
      // Pages that failed to refresh are asked again first; the list stays until they are in.
    } else {
      if (!feed.shown?.hasMore) return Promise.resolve();
      feed.error = NO_ERROR;
      feed.wanted = wanted;
      askRemoved(feed);
    }
    settleOutside(feed);
    site.update();
    return wanted.promise;
  };

  /**
   * A feed paged by offsets (its next page parameter is a number) whose loaded page holds a row that a remove the server
   * confirmed hides: that page is from before the removal, the server's rows after the row have moved up by one since,
   * and the next offset would skip one. The page is asked again before the next one (the pages after it follow, each
   * behind the one before: see `step`). Pages by cursor name the next page by an item, which a removal does not move.
   * Page one a parent handed over is the parent's to ask.
   */
  const askRemoved = (feed: Feed) => {
    const { pages } = feed;
    const last = pages.at(-1);
    if (!feed.active || feed.refresh || !last?.good || pages.some((page) => page.running !== undefined || page.failed || !page.good)) return;
    if (typeof feed.callbacks.next(chainOf(feed, last, feed.callbacks), last.param) !== 'number') return;
    const index = pages.findIndex((page) => !page.given && optimism.removedIn(feed.client, page.key, page.good!.data));
    if (index < 0) return;
    feed.gapped = true;
    request(feed, pages[index]!, 'network-only', consistency(feed, index, 'removed'));
  };

  /** Asks the pages that failed again, the first of them settling `wanted`; false when none failed. */
  const askFailed = (feed: Feed, wanted: Deferred, why: (page: Page) => Why): boolean => {
    const failed = feed.pages.filter((page) => page.failed);
    if (!failed.length) return false;
    feed.error = NO_ERROR;
    for (const page of failed) {
      page.failed = undefined;
      if (feed.active) request(feed, page, 'network-only', why(page));
    }
    failed[0]!.more = wanted;
    return true;
  };

  /**
   * `feed.retry()`: does again what failed (`feed.error.during`), and nothing when nothing
   * did. A page `loadMore()` asked for is asked again as `loadMore()` asks; a refresh
   * (`refetch(feed)`, `pollInterval`) runs again from page one, once: under a poll it is no
   * second timer, the poll's ticks go on as before; a page the feed or the cache asked again
   * (`consistency`, `mutation`, `cache`, `stale`) is asked again. Never rejects: a failure
   * shows in `feed.error` again.
   */
  const retry = (site: Site): Promise<void> => {
    const feed = site.feed;
    const during = feed?.error?.during;
    if (!feed || !during) return Promise.resolve();
    if (during === 'page') return loadMore(site);
    const again: Why = { reason: 'refetch', cause: { name: 'retry' } };
    if (during === 'refetch' || during === 'poll') {
      const done = because(again, () => refetchPages(site, 'network-only'));
      site.update();
      return done.catch(() => {});
    }
    const pending = feed.wanted ?? feed.pages.find((page) => page.more)?.more;
    if (pending) return pending.promise;
    const wanted = deferred();
    if (!askFailed(feed, wanted, () => again)) {
      // The page that failed was never on screen and was dropped: the feed ends before it.
      feed.error = NO_ERROR;
      wanted.resolve();
    }
    settleOutside(feed);
    site.update();
    return wanted.promise;
  };

  /**
   * Reloads the feed from its first page: the first page is requested again, and each
   * page after it is then behind the one before it, so it is requested again in turn,
   * with the parameter the refreshed page before it gives. The list on screen stays
   * until the chain is consistent again. Calls while it runs share it.
   */
  const refetchPages = (site: Site, policy: RequestPolicy): Promise<void> => {
    const feed = site.feed;
    // A skipped feed sent nothing, and has nothing to refresh.
    if (!feed || feed.skipped) return Promise.resolve();
    if (feed.lost) {
      feed.error = feedError(feed.artifact, feed.query, feed.lost, 'refetch');
      site.update();
      return Promise.reject(feed.lost);
    }
    const since = lastWrite(feed.client);
    const replaced = feed.refresh;
    if (replaced && replaced.since >= since) {
      // One the feed started itself (overlapping pages) is this call's from now on.
      replaced.asked = true;
      return replaced.promise;
    }
    // A tick of its own: data already in, even when no result advanced the clock since (a
    // feed whose subscriptions have not opened yet), is from before it.
    const refresh: Refresh = { ...deferred(), stamp: ++clock, since, policy, error: undefined, asked: true };
    // The client wrote since the running one started: what it waits for may not show the
    // write. This one replaces it, and its callers wait for this one (as `refetch(query)`).
    if (replaced) refresh.promise.then(replaced.resolve, replaced.reject);
    feed.refresh = refresh;
    feed.error = NO_ERROR;
    feed.strayed = false;
    for (const page of feed.pages) {
      page.failed = undefined;
      // A request of the page on its way (a fetch elsewhere, the cache asking again: urql
      // handed the page's result out again as stale) is shared, as `refetch(query)` shares
      // one, when it was sent after the client's last write: its answer counts as the
      // refresh's, and nothing more is sent for the page. One the replaced refresh sent is
      // asked again now; urql forwards it although the key is on its way (see ledger.ts).
      if (page.running === undefined) continue;
      if (requestOnItsWay(feed.client, page.key)) page.running = refresh.stamp;
      else if (replaced) page.running = undefined;
    }
    settleOutside(feed);
    return refresh.promise;
  };

  /**
   * `pollInterval`: refreshes the feed every `interval` milliseconds while it is shown and
   * the page is visible, as a mutation's refresh does: every loaded page, each object once,
   * the list on screen kept until they are in. A tick while `loadMore()`, a refresh or a
   * page's request runs is skipped. A failure shows in `feed.error` and the next tick asks
   * again; a poll that succeeds clears it. When the page becomes visible again after an
   * interval passed, it refreshes at once.
   */
  const poll = (site: Site, feed: Feed, interval: number | undefined): (() => void) => {
    if (!interval || interval <= 0 || !Number.isFinite(interval)) return () => {};
    const doc = typeof document === 'undefined' ? undefined : (document as { visibilityState?: string; addEventListener?: Function; removeEventListener?: Function });
    const visible = () => doc?.visibilityState !== 'hidden';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let stopped = false;
    let last = now();
    const schedule = (delay: number) => {
      if (stopped || busy || timer !== undefined) return;
      timer = setTimeout(tick, Math.max(0, delay));
    };
    const tick = () => {
      timer = undefined;
      // A hidden page waits; becoming visible resumes it.
      if (stopped || !visible()) return;
      last = now();
      const running = feed.refresh || feed.wanted || feed.pages.some((page) => page.more || page.running !== undefined);
      if (site.feed !== feed || !feed.active || feed.skipped || feed.lost || feed.thrown || running) return schedule(interval);
      const refresh: Refresh = { ...deferred(), stamp: ++clock, since: lastWrite(feed.client), policy: 'network-only', error: undefined, poll: true };
      feed.refresh = refresh;
      for (const page of feed.pages) page.failed = undefined;
      busy = true;
      refresh.promise
        .then(() => {
          // In again: what failed before does not any more.
          if (feed.error !== NO_ERROR && !feed.pages.some((page) => page.failed)) {
            feed.error = NO_ERROR;
            site.update();
          }
        }, () => {})
        .finally(() => {
          busy = false;
          schedule(interval - (now() - last));
        });
      // From a timer, so no caller's reason: every page it asks for, the first included, is the poll's.
      because({ reason: 'refetch', cause: { name: 'poll' } }, () => settleOutside(feed));
    };
    const onVisibility = () => {
      if (!visible() || busy) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      schedule(interval - (now() - last));
    };
    doc?.addEventListener?.('visibilitychange', onVisibility);
    schedule(interval);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      doc?.removeEventListener?.('visibilitychange', onVisibility);
    };
  };

  /**
   * The route a parent's result noted on the object a feed read again by its path starts
   * from (see routes.ts), or why there is none: the object did not come from a result of a
   * query that selects page one (data made in code, `mock()`, a copy, a server component's
   * props), and the feed cannot read later pages. Never a search for another way.
   */
  const routeOf = (artifact: OperationArtifact, value: unknown): { note: RouteNote } | { lost: CombinedError } => {
    const original = optimism.unpatched(unguarded(value));
    const note = noteOf(original, artifact.name);
    if (note) return { note };
    const type = artifact.feed!.type;
    return {
      lost: new CombinedError({
        networkError: new Error(
          `tactiql: ${artifact.name} cannot read later pages: they read the ${type} again by the path the parent's query took to it, and ` +
            `the ${type} it was given was not handed out by a query that selects its first page (data made in code or with mock(), ` +
            `a copy such as { ...object }, or a server component's props), so there is no path to take. Pass the object a query ` +
            `handed out, or give the call a way to read the ${type} by its key: refetchFrom, or refetch in tactiql.config.ts.`,
        ),
      }),
    };
  };

  /** The document of a feed whose route is lost (see `routeOf`): nothing is ever sent with it. */
  const lostDocuments = new WeakMap<OperationArtifact, DocumentInput>();
  const lostDocument = (artifact: OperationArtifact): DocumentInput => {
    let document = lostDocuments.get(artifact);
    if (!document) lostDocuments.set(artifact, (document = { kind: 'Document', definitions: [], documentId: artifact.name } as unknown as DocumentInput));
    return document;
  };

  const startPages = (
    artifact: OperationArtifact,
    variables: PageVariables,
    page: PageCallback,
    then: PagesThen,
    options?: PagesOptions,
    source?: PagesSource,
  ): Pages<unknown> => {
    const direction = directionOf(then);
    if (!direction) throw new Error('tactiql: startPages() takes the function of the page after one, or { next } or { previous }, after the page function.');
    const { next, backward } = direction;
    const client = host.useClient('startPages');
    // `isRefreshing(feed)` is false while hydrating: the first client render matches the server's HTML.
    const hydratingHTML = host.useHydrating?.() ?? false;
    const [, setVersion] = host.useState(() => 0);
    const [site] = host.useState<Site>(() => {
      const created: Site = {
        mounted: false,
        feed: undefined,
        draft: undefined,
        update: () => {
          if (created.mounted) setVersion((version) => version + 1);
        },
        loadMore: () => loadMore(created),
        retry: () => retry(created),
        last: undefined,
        previous: undefined,
      };
      return created;
    });
    // A callback threw while the feed settled outside rendering: it goes to the error boundary.
    const crashed = site.feed?.thrown ?? site.draft?.thrown;
    if (crashed) throw crashed.error;
    const partial = !!options?.partial;
    // A feed read again by the path its parent's query took: the route that query noted on page one's object.
    const routed = artifact.feed?.via === 'path' && source ? routeOf(artifact, source.value) : undefined;
    const note = routed && 'note' in routed ? routed.note : undefined;
    if (note) artifact = note.route.pages;
    const query = routed && !note ? lostDocument(artifact) : host.toDocument(artifact);
    // Later pages are sent with the values the parent's request was sent with, never computed again.
    const own = variables;
    const pageVariables: PageVariables = note ? (param) => { const [values, resolved] = own(param); return [{ ...note.variables, ...values }, resolved]; } : variables;
    // A nested feed's pages are asked in the values its parent object came in, unless the call names its own.
    const values = callDirectives(options) ?? (source ? valuesOfData(optimism.unpatched(unguarded(source.value))) : undefined);
    const callbacks = sendingDirectives(client, artifact, { variables: pageVariables, page, next }, values);
    // The committed feed, or the one a render for these variables already started;
    // a feed for other variables starts over. Nothing committed changes while rendering.
    let feed = matches(site.feed, client, query, callbacks, backward) ? site.feed : matches(site.draft, client, query, callbacks, backward) ? site.draft : undefined;
    if (!feed) {
      feed = startFeed(client, artifact, query, callbacks, partial, backward, source);
      if (feed.nested) feed.nested.note = note;
      if (routed && 'lost' in routed) feed.lost = routed.lost;
      owners.set(feed, site);
      site.draft = feed;
    }
    // `partial` is set as the render commits (below): a render a transition leaves pending must not change it.
    feed.stableUnder = options?.stableUnder;
    const current = feed;
    // What this render made of the feed, committed with it: a render React does not commit
    // (a pending transition) must not change the callbacks `loadMore`, `refetch` and the
    // pages' subscriptions go by, nor the list they keep on screen.
    const rendered: { callbacks: Callbacks; shown: Shown | undefined; complete?: boolean; asServer?: boolean } = { callbacks, shown: undefined };
    host.useLayoutEffect(() => {
      const before = site.feed;
      site.feed = current;
      if (site.draft === current) site.draft = undefined;
      // The feed it replaces starts nothing from now on (Preact cleans up its passive effect
      // after paint: a refresh of it could ask for a page of arguments no longer shown).
      if (before && before !== current && before.active) deactivate(before);
      return () => {};
    }, [site, current]);

    // On screen from the commit that shows it to the one that removes or hides it (see `onScreen`).
    host.useLayoutEffect(() => {
      current.onScreen = true;
      // Shown again (a boundary that hid it shows it): what was kept back for its pages is asked.
      for (const page of current.pages) shownAgain(current.client, page.key, sentWhenShown);
      return () => void (current.onScreen = false);
    }, [current]);
    host.useLayoutEffect(() => {
      current.callbacks = rendered.callbacks;
      // `partial` too is the committed render's: what the pages keep of an answer with errors.
      current.partial = partial;
      if (rendered.shown) show(current, rendered.shown);
      return () => {};
    }, [current, rendered]);
    // A render that hydrated handed out the list as the server rendered it: what the tab has pending (a mutation called
    // before the hydration rendered) shows in the render right after the commit.
    host.useLayoutEffect(() => {
      if (rendered.asServer) setVersion((version) => version + 1);
      return () => {};
    }, [rendered]);
    // A nested feed's page one is the parent's data of the render committed last.
    const given = source?.value;
    host.useLayoutEffect(() => {
      if (source) adopt(current, given);
      return () => {};
    }, [current, given]);
    host.useEffect(() => {
      site.mounted = true;
      activate(current);
      // Preact runs effects after paint: an overlay that changed what the pages show since
      // the render (a mutation's result), or an error `loadMore()` set meanwhile (see `routeOf`),
      // could not re-render a site that was not mounted.
      if (patchedAnew(current) || (current.lost && site.last?.error !== current.error)) site.update();
      return () => {
        site.mounted = false;
        deactivate(current);
      };
    }, [site, current]);
    // api.setDirectives(): rendered again, the feed starts over in the new values (after the
    // effect above: `site.update` renders a mounted site only).
    const seen = directivesSeen(client);
    host.useEffect(() => onDirectivesChange(client, site.update, seen), [client, site]);
    // `isRefreshing(feed)`: rendered again when a request asking again for a page it shows goes
    // out or is answered. Watched again each commit: `loadMore()` adds pages.
    host.useLayoutEffect(() => {
      if (!rendered.complete || feed.skipped) return () => {};
      return watchPages(current, () => {
        const last = saidOf(site.last);
        if (site.feed === current && last && !last.stale && refreshingPages(current) !== last.refreshing) site.update();
      });
    }, [site, current, rendered]);
    // Registered once a render of it has its data: Preact runs the layout effects of a render
    // that suspended, and never cleans them up. A feed watched so, its page one never in, would
    // say that page is on its way (`replacing`) for good, and hold a patch over it.
    host.useLayoutEffect(() => {
      if (rendered.complete) current.unwatch ??= watch(current);
      return () => {};
    }, [current, rendered]);
    host.useLayoutEffect(() => () => {
      current.unwatch?.();
      current.unwatch = undefined;
    }, [current]);
    // Started once a render of it has its data, as `watch` is: Preact runs the layout effects
    // of a render that suspended and never cleans them up, so a poll started there would tick
    // beside the committed one's for good. Stopped when the commit no longer shows the feed
    // (Preact runs passive cleanups after paint, also on unmount).
    const interval = options?.pollInterval;
    host.useLayoutEffect(() => {
      const polling = current.polling;
      if (!rendered.complete || (polling?.site === site && polling.interval === interval)) return () => {};
      polling?.stop();
      current.polling = { site, interval, stop: poll(site, current, interval) };
      return () => {};
    }, [site, current, interval, rendered]);
    host.useLayoutEffect(() => () => {
      current.polling?.stop();
      current.polling = undefined;
    }, [current]);
    // The second callback runs with this render's closure: when what it says about the
    // loaded pages changed (a lower cap), the chain is reloaded or cut where it differs.
    host.useEffect(() => {
      settleOutside(current);
      return () => {};
    }, [current, next]);

    if (feed.skipped) {
      // Every root field of the first page is excluded: nothing is sent, and there are no pages.
      site.previous = undefined;
      rendered.complete = true;
      return handOutPages(site, { values: [], hasMore: false, sources: [] }, false, NO_ERROR, false, partial, backward);
    }

    // The first page suspends, like `startQuery()`; later pages arrive through their subscriptions.
    const first = feed.pages[0]!;
    if (!first.good) {
      let result: OperationResult;
      try {
        // The call site showed a list of other arguments: its new first page is for them.
        const earlier = site.feed && site.feed !== feed ? site.feed.pages[0]?.variables : undefined;
        const why: Why | undefined = earlier
          ? (() => { const changed = [...new Set([...Object.keys(earlier), ...Object.keys(first.variables)])].filter((name) => stringifyVariables(earlier[name]) !== stringifyVariables(first.variables[name])); return { reason: changedBy(artifact, changed), cause: { name: artifact.name, variables: changed } }; })()
          : undefined;
        feed.replaced = why;
        result = asking(feed, why, () => host.awaitResult(client, query, first.variables, first.key, feed.context, feed.parts ? artifact : undefined));
      } catch (thrown) {
        // `keepPrevious`: the list of the previous arguments stays while the first page of
        // these loads, when it has the same shape. The site renders again once it is in.
        // Only a list of this client: under another one (a `Provider` switch) nothing of it stays.
        const previous = site.previous?.client === client ? site.previous : undefined;
        const committed = site.feed?.client === client ? site.feed : undefined;
        const shown = previous?.shown ?? (committed !== feed ? committed?.shown : undefined);
        const before = previous?.variables ?? committed?.pages[0]?.variables;
        const owner = previous?.feed ?? committed;
        if (options?.keepPrevious && thrown instanceof Promise && shown && owner && before && host.sameShape(artifact, before, first.variables)) {
          // The server's pages of those arguments with the overlays as they are now: one
          // taken back (a failed mutation) or confirmed since leaves or changes them there too.
          const kept = repatched(owner, shown, owner.callbacks);
          site.previous = { client, feed: owner, shown: kept, variables: before, error: previous?.error ?? committed?.error };
          void thrown.then(() => site.update());
          rendered.complete = true;
          return handOutPages(site, kept, true, site.previous.error, true, partial, backward);
        }
        throw thrown;
      }
      const error = feed.parts ? pageError(result.error) : result.error;
      if (error && (result.data == null || !partial)) throw queryError(artifact, query, error);
      if (result.data == null) throw new Error(`tactiql: ${artifact.name} returned no data.`);
      first.good = result;
      // Sent when the feed started: a `refetch(feed)` started since does not take it for its answer.
      first.sent = stamp(result.data, first.opened);
    }
    site.previous = undefined;
    const before = feed.shown;
    let shown: Shown;
    const handed = feed.nested && feed.nested.source !== source!.value ? handedOver(feed, feed.nested, source!.value, callbacks, before) : undefined;
    const now = handed ? undefined : consistent(feed, callbacks);
    if (handed) {
      shown = handed;
    } else if (now) {
      const same = before && before.hasMore === now.hasMore && before.values.length === now.values.length &&
        before.values.every((value, index) => value === now.values[index]);
      shown = same ? before : now;
    } else if (before) {
      shown = repatched(feed, before, callbacks);
    } else {
      // The first page is in, so the feed has been consistent at least with that page alone.
      valueOf(feed, first, callbacks);
      shown = listOf(feed, callbacks, [sourceOf(first)], next(chainOf(feed, first, callbacks), first.param) != null);
    }
    // Page one handed over with errors inside its list (the parent shows it with `partial`): a
    // first page with errors, which only a feed with `partial` shows, like a feed's own.
    const head = shown.sources[0];
    if (!partial && head?.page.given && head.good.error) throw head.good.error;
    rendered.shown = shown;
    const loading = !!feed.wanted || feed.pages.some((candidate) => !!candidate.more);
    // Its pages overlapped and are being asked for again: what shows may change (see `checkOverlap`).
    // A nested feed's parent shown for its query's previous arguments (`keepPrevious`): so is the feed.
    const parentStale = !!feed.nested && typeof source?.value === 'object' && source.value !== null && host.parentStale(client, unguarded(source.value) as object);
    rendered.complete = true;
    const checking = !!feed.refresh?.overlap || parentStale;
    // Hydrating: the list as the server rendered it, and nothing refreshing (the first client render matches its HTML).
    const out = hydratingHTML ? asServer(feed, shown, callbacks) : shown;
    rendered.asServer = out !== shown;
    return handOutPages(site, out, loading, feed.error, false, partial, backward, checking, !checking && !hydratingHTML && typeof document !== 'undefined' && refreshingPages(feed));
  };

  /**
   * What a render shows when the parent hands over a new object for page one, before the
   * feed adopts it (see `adopt`): the list with that page one, when it is the whole list
   * or the same page as before; otherwise the list on screen, until the later pages are in again.
   */
  const handedOver = (feed: Feed, nested: Nested, value: unknown, callbacks: Callbacks, before: Shown | undefined): Shown => {
    const first = feed.pages[0]!;
    const view = viewOf(feed, first, resultFor(feed, nested, value));
    valueOf(feed, view, callbacks);
    const hasMore = callbacks.next(chainOf(feed, view, callbacks), view.param) != null;
    if (!before || !hasLaterPages(feed) || !hasMore) return listOf(feed, callbacks, [sourceOf(view)], hasMore);
    // The same page one as the feed has (see `reconcile`): the pages after it are still its own.
    const keep = reconcile(feed, first, view, 'render', callbacks) === 'keep';
    return (keep && consistent(feed, callbacks, view)) || repatched(feed, before, callbacks);
  };

  /** A `{ previous }` feed's values in list order (the chain's reversed), the same array for the same list. */
  const reversed = new WeakMap<readonly unknown[], readonly unknown[]>();
  const inListOrder = (values: readonly unknown[]): readonly unknown[] => {
    let found = reversed.get(values);
    if (!found) reversed.set(values, (found = values.length > 1 ? [...values].reverse() : values));
    return found;
  };

  /** The `Pages` object for a list: the one handed out last when nothing changed. */
  const handOutPages = (site: Site, shown: Shown, loading: boolean, error: FeedError | undefined, previous: boolean, partial: boolean, backward: boolean, checking = false, refreshing = false): Pages<unknown> => {
    const last = site.last as (Pages<unknown> & PreviousPages<unknown>) | undefined;
    // Data of earlier arguments: the development check does not check the arguments of reads on it.
    for (const value of shown.values) markStale(value, previous);
    const stale = previous || checking;
    const values = backward ? inListOrder(shown.values) : shown.values;
    const more = !previous && shown.hasMore;
    if (last && last.pages === values && (backward ? last.hasPrevious : last.hasMore) === more && last.loading === loading && last.error === error &&
      handed.get(last)?.stale === stale && handed.get(last)?.refreshing === refreshing) {
      return last;
    }
    // A `{ previous }` feed: the pages in list order, and the members of its direction.
    const pages = (backward
      ? { pages: values, hasPrevious: more, loading, error, loadPrevious: site.loadMore, retry: site.retry } satisfies PreviousPages<unknown>
      : { pages: values, hasMore: more, loading, error, loadMore: site.loadMore, retry: site.retry } satisfies Pages<unknown>) as Pages<unknown>;
    const feed = site.feed ?? site.draft;
    // Page one handed over by the parent: its errors as the parent's query has them. In the
    // order of the pages handed out (list order, for a `{ previous }` feed).
    const sources = backward ? [...shown.sources].reverse() : shown.sources;
    const errors = partial && feed
      ? sources.flatMap((source) => givenErrors.get(source.good) ?? errorEntries(feed.query, source.good.error))
      : [];
    handed.set(pages, { errors: errors.length ? Object.freeze(errors) : NO_ERRORS, stale, refreshing });
    sites.set(pages, site);
    site.last = pages;
    return pages;
  };

  /**
   * A feed outside rendering (`api.live()` of a feed definition): the same chain of pages
   * as `startPages()`, started at once, its first page subscribed to rather than awaited;
   * `update` is called whenever what it shows may have changed, and `read()` says what.
   */
  const runPages = (
    client: Client,
    artifact: OperationArtifact,
    callbacks: Callbacks,
    partial: boolean,
    context: Partial<OperationContext> | undefined,
    update: () => void,
    backward = false,
    directives?: DirectiveValues,
  ): PagesRun => {
    const query = host.toDocument(artifact);
    const feed = startFeed(client, artifact, query, sendingDirectives(client, artifact, callbacks, directives), partial, backward);
    if (context) feed.context = context;
    const run: Site = {
      mounted: true,
      feed,
      draft: undefined,
      update: () => {
        if (run.mounted) update();
      },
      loadMore: () => loadMore(run),
      retry: () => retry(run),
      last: undefined,
      previous: undefined,
    };
    owners.set(feed, run);
    const unwatch = watch(feed);
    activate(feed);
    let view: PagesView | undefined;
    // `isRefreshing`: watched again when the pages change (`loadMore()` adds one).
    let watched: { keys: string; stop: () => void } | undefined;
    const watchKeys = () => {
      const keys = feed.pages.map((page) => page.key).join();
      if (watched?.keys === keys) return;
      watched?.stop();
      watched = { keys, stop: watchPages(feed, () => { if (run.mounted && view && view.refreshing !== (!view.stale && !!view.values && refreshingPages(feed))) update(); }) };
    };
    const read = (): PagesView => {
      // What a callback threw while the feed settled: the reader gets it.
      if (feed.thrown) throw feed.thrown.error;
      const first = feed.pages[0]!;
      let shown: Shown | undefined;
      if (feed.skipped) shown = { values: [], hasMore: false, sources: [] };
      else if (first.good) {
        const before = feed.shown;
        const now = consistent(feed, feed.callbacks);
        if (now) {
          const same = before && before.hasMore === now.hasMore && before.values.length === now.values.length &&
            before.values.every((value, index) => value === now.values[index]);
          shown = same ? before : now;
        } else if (before) {
          shown = repatched(feed, before, feed.callbacks);
        } else {
          // The first page is in, so the feed has been consistent at least with that page alone.
          valueOf(feed, first, feed.callbacks);
          shown = listOf(feed, feed.callbacks, [sourceOf(first)], feed.callbacks.next(chainOf(feed, first, feed.callbacks), first.param) != null);
        }
        show(feed, shown);
        for (const value of shown.values) markStale(value, false);
      }
      const errors = partial && shown ? (backward ? [...shown.sources].reverse() : shown.sources).flatMap((source) => errorEntries(feed.query, source.good.error)) : [];
      const next: PagesView = {
        values: shown && (backward ? inListOrder(shown.values) : shown.values),
        hasMore: !!shown?.hasMore,
        backward,
        loading: shown ? !!feed.wanted || feed.pages.some((page) => !!page.more) : !first.failed,
        error: feed.error,
        errors: errors.length ? Object.freeze(errors) : NO_ERRORS,
        stale: !!feed.refresh?.overlap,
        refreshing: !feed.refresh?.overlap && !!shown && refreshingPages(feed),
      };
      if (run.mounted) watchKeys();
      // The same view when nothing changed: signals compare with `===`.
      if (view && view.values === next.values && view.hasMore === next.hasMore && view.loading === next.loading && view.error === next.error &&
        view.stale === next.stale && view.refreshing === next.refreshing && (view.errors === next.errors || (!view.errors.length && !next.errors.length))) {
        return view;
      }
      return (view = next);
    };
    return {
      key: feed.pages[0]!.key,
      read,
      loadMore: run.loadMore,
      retry: run.retry,
      refetch: (policy) => refetchPages(run, policy),
      adopt: (target) => void sites.set(target, run),
      stop: () => {
        if (!run.mounted) return;
        run.mounted = false;
        deactivate(feed);
        unwatch();
        watched?.stop();
      },
    };
  };

  return {
    startPages,
    runPages,
    /** `errorsOf` for a `Pages` object: the errors of the pages it shows (with `partial`); undefined for anything else. */
    errorsOf(target: unknown): readonly QueryErrorEntry[] | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.errors : undefined;
    },
    /** `isStale` for a `Pages` object; undefined for anything else. */
    isStale(target: unknown): boolean | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.stale : undefined;
    },
    /** `isRefreshing` for a `Pages` object; undefined for anything else. */
    isRefreshing(target: unknown): boolean | undefined {
      return typeof target === 'object' && target !== null ? handed.get(target)?.refreshing : undefined;
    },
    /** `refetch` for a `Pages` object `startPages()` returned; undefined for anything else. */
    refetcher(target: unknown): ((requestPolicy: RequestPolicy) => Promise<void>) | undefined {
      const site = typeof target === 'object' && target !== null ? sites.get(target) : undefined;
      return site && ((requestPolicy) => refetchPages(site, requestPolicy));
    },
  };
}
