/**
 * The views on screen, per urql client: every mounted `startQuery()` call site, `startPages()`
 * feed and live query registers here, whether or not anything changes the screen. The store of
 * mutations and subscription events (optimistic.ts, installed by `installMutations()` where the
 * code has a mutation, a subscription or `api.accept()`) finds them here: it may be loaded after
 * queries mounted (the chunk of a lazy route), and decides for them as for its own.
 *
 * Kept here, before the store is loaded, is what it needs of that time: the views, the keys the
 * staleness rule decided for each (none can be stale before the first patch), what views that
 * left kept of their keys under urql's document cache (`Retired`), the variables and request
 * policy each key was received with, and the feeds' lookup. The store shares these collections.
 * Every function below hands over to the store once it is loaded; before, it does what the store
 * does with no mutation and no patch: nothing changes the data, nothing is stale.
 */
import type { Client, Operation, RequestPolicy } from '@urql/core';
import type { AcceptOptions } from './accept.ts';
import type { OperationArtifact } from './index.ts';
import type { Places } from './refetch-rule.ts';
import type { EventLists, NullableShape, Pending, Received, Request } from './optimistic.ts';
export type { EventLists, Pending, Received, Request };
import { features, notInstalled } from './features.ts';
import { onScreen } from './reasons.ts';

declare const process: { env: { NODE_ENV?: string } };

type DocumentNode = Operation['query'];

/** A query's variables and document, which an insert's list is compared with. */
export interface Asked {
  readonly variables: Readonly<Record<string, unknown>> | undefined;
  readonly document: DocumentNode | undefined;
}

/** The views of a client, and what the store keeps of each key from before it was loaded (see the module comment). */
export interface Holder {
  readonly client: Client;
  readonly views: Set<View>;
  /**
   * Per mounted view: the keys it showed that the staleness rule has decided for this
   * mount (see `watch`). A key the view shows that is not in it yet is checked once.
   */
  readonly decided: Map<View, Set<number>>;
  /**
   * Views that left the screen, kept for their keys' next mount, oldest first (see `retire`):
   * at most `RETIRED` of them.
   */
  readonly retired: Set<Retired>;
  /** The variables and document each query key was last received with. */
  readonly variables: Map<number, Asked>;
  readonly policies: Map<number, string | undefined>;
}

interface Screen extends Holder {
  /** Set while a check of the views' keys is queued (see `checkSoon`). */
  checking: boolean;
  /** Until the current task's microtasks: the decided keys of views that just left, with the data each showed (see `watch`). */
  left: Map<number, unknown> | undefined;
}

const screens = new WeakMap<Client, Screen>();

/** The views of the client; made, with what tells the request tagging what is on screen, the first time it is asked. */
export function screenOf(client: Client): Holder {
  let screen = screens.get(client);
  if (!screen) {
    const made: Screen = { client, views: new Set(), decided: new Map(), retired: new Set(), variables: new Map(), policies: new Map(), checking: false, left: undefined };
    screen = made;
    screens.set(client, made);
    // Views register as their render commits, before urql's hooks subscribe: what they show
    // counts for the requests of their keys (see reasons.ts `owedAsks`, `afterCache`).
    onScreen(client, { shown: (key) => shownOf(made, key), refill: (operation) => features.store?.refill(client, operation) });
  }
  return screen;
}

/**
 * A mounted `startQuery()` call site or `startPages()` feed. Views register while
 * mounted, whether or not any overlay exists, so a mutation can reach what is on screen.
 */
export interface View {
  /** The object types the view's query can contain (`artifact.typenames`): what `refetch: ['Todo']` reaches. */
  readonly typenames?: readonly string[] | undefined;
  /** Where the view's query can hold each keyed type (its artifact's `open` and `reads`): whether a result patched it in full. */
  readonly places?: Places | undefined;
  /** The query keys this view shows, with the response data it last received for each. */
  shown(): Iterable<readonly [key: number, data: unknown]>;
  /** Whether the view last received a result for the key that is being refreshed, or none yet. */
  loading(key: number): boolean;
  /** The overlays changed: render again if what this view shows changes. */
  changed(): void;
  /**
   * Requests the key again from the network, keeping what is shown until it is in.
   * False when the view cannot now (a feed that is not mounted yet).
   */
  reexecute(key: number): boolean;
  /**
   * Whether what the view shows for the key is an older result than the last it received:
   * a feed holds a page's new result back until its chain of pages is consistent. The
   * overlays stay over what it shows until it shows the new one (see `displayed`).
   */
  holds?(key: number): boolean;
  /**
   * A feed: the fields of its items whose change does not move one (`stableUnder`), which its
   * pages are decided by together (see `stays` in refetch-rule.ts).
   */
  stableUnder?(): readonly string[] | undefined;
  /**
   * Keys the view loads to show in place of what it shows (`keepPrevious`: new arguments):
   * their answers may predate a mutation that settles meanwhile, so its overlay holds them too.
   */
  replacing?(): Iterable<number>;
  /** Keys whose response is still arriving in parts (`<Later>`): an event's insert waits there for its list. */
  coming?(): Iterable<number>;
}

/**
 * A view that left the screen while urql's document cache held its keys: what it showed of
 * each, as it last received it. A mutation decides for it as for a mounted view (`decideViews`):
 * where the rule leaves it alone, the cache lets go of its result all the same (`store.dropped`),
 * and the key's next mount is answered by `refill` with this data and the confirmed patches over
 * it, as the view would show it had it stayed mounted. Anything that would have asked a mounted
 * view drops it, and that mount asks, as it does without one.
 */
export interface Retired extends View {
  readonly data: ReadonlyMap<number, unknown>;
  /**
   * Its keys the staleness rule left to the overlays, as it does a mounted view's (see
   * `patched`): the next view that shows the key from the cache takes this over (`refreshStale`).
   */
  readonly decided: Set<number>;
}

/** How many views a client keeps once they left the screen (a feed is one): the oldest goes first. */
export const RETIRED = 50;

/** Clients whose cache is urql's document cache (see `documentCache`): the only ones that keep views that left. */
export const documentCaches = new WeakSet<Client>();

/**
 * The client's cache is urql's document cache (`connect` makes it so when its exchanges have
 * `cacheExchange`): a key it lets go of after a mutation is answered by what tactiql kept of a
 * view that left (`Retired`). A normalized cache keeps its own data: nothing is kept for it.
 */
export function documentCache(client: Client): void {
  documentCaches.add(client);
}


/**
 * A view leaves the screen: what it showed of each key no other view shows is kept, for the
 * key's next mount (see `Retired`). Not on a server (a client per request, no mutations), not
 * under a normalized cache, nor for a key loading or held back (what it shows is older than
 * what the view received).
 */
export function retire(store: Holder, view: View, shown: readonly (readonly [number, unknown])[], decided: ReadonlySet<number>): void {
  if (typeof window === 'undefined' || !documentCaches.has(store.client) || current?.deref() !== store.client) return;
  const live = new Set<number>();
  for (const other of store.views) for (const [key] of other.shown()) live.add(key);
  const kept = shown.filter(([key, data]) => data != null && !live.has(key));
  if (!kept.length || kept.length !== shown.length && view.stableUnder) return;
  for (const key of kept.map(([key]) => key)) dropRetired(store, key);
  const stable = view.stableUnder?.();
  const record: Retired = {
    data: new Map(kept),
    decided: new Set(kept.map(([key]) => key).filter((key) => decided.has(key))),
    typenames: view.typenames,
    places: view.places,
    ...(view.stableUnder ? { stableUnder: () => stable } : {}),
    shown: () => record.data.entries(),
    loading: () => false,
    changed: () => {},
    // What would ask the view again lets it go: the key's next mount asks, as without it.
    reexecute: () => {
      store.retired.delete(record);
      return true;
    },
  };
  store.retired.add(record);
  for (const oldest of store.retired) {
    if (store.retired.size <= RETIRED) break;
    store.retired.delete(oldest);
  }
}

/**
 * The client the last view mounted under. A view that mounts under another one may be the app
 * replacing its client (a Provider switch, signing out): a view that stayed mounted would have
 * moved to it, and asked there. The views the former client kept are let go, and none is kept
 * for it any more (its old screen unmounting after the switch). Two Providers on one page lose
 * them the same way: a plain miss, as without them.
 */
let current: WeakRef<Client> | undefined;
export function mountsUnder(client: Client): void {
  const former = current?.deref();
  if (former === client) return;
  if (former) screens.get(former)?.retired.clear();
  current = new WeakRef(client);
}

/**
 * The cache's data of the key is replaced from elsewhere (a server's payload, restored by
 * hydration): what a view that left kept of it is older, and is let go.
 */
export function replacedFor(client: Client, key: number): void {
  const store = screens.get(client);
  if (store?.retired.size) dropRetired(store, key);
}

/** For tests: the keys the client keeps of views that left the screen, oldest first. */
export function retiredKeys(client: Client): number[] {
  return [...(screens.get(client)?.retired ?? [])].flatMap((record) => [...record.data.keys()]);
}

/** Lets go of the retired view that has the key: its next mount asks, as without one. */
export function dropRetired(store: Pick<Holder, 'retired'>, key: number): void {
  for (const record of store.retired) if (record.data.has(key)) store.retired.delete(record);
}

/** The retired view that has the key, if any. */
export function retiredOf(store: Pick<Holder, 'retired'>, key: number): Retired | undefined {
  for (const record of store.retired) if (record.data.has(key)) return record;
  return undefined;
}

/** What a mounted view shows of the key, as it last received it; `undefined` when none shows it. */
export function shownOf(store: Pick<Holder, 'views'>, key: number): unknown {
  for (const view of store.views) for (const [shown, data] of view.shown()) if (shown === key && data !== undefined) return data;
  return undefined;
}

/** What `patch` made a copy of: response data without the overlays. */
export const originals = new WeakMap<object, object>();

/** The response data a patched object (or array) was made from; the value itself when it is not a copy. */
export function unpatched<T>(value: T): T {
  let current: unknown = value;
  while (typeof current === 'object' && current !== null && originals.has(current)) current = originals.get(current);
  return current as T;
}

/** Page one of a nested feed, which is its parent's: the list's object (`null`: the root), its response key, and the feed's other pages. */
export interface GivenPage {
  readonly parent: unknown;
  readonly key: string;
  readonly owner?: { readonly typename: string; readonly keys: readonly string[] } | undefined;
  /** A parent without key fields: the query key whose data has it, and where (see `placeOf`). */
  readonly place?: Place | undefined;
  readonly except: (key: number) => boolean;
}

/** A place in a query's response data: the query key, and the response keys and list indexes to it. */
export interface Place {
  readonly key: number;
  readonly path: readonly (string | number)[];
}

/**
 * Where a mounted view shows an object of response data: the first query key whose data
 * has it, found by identity. What a list of a parent without key fields is known by.
 */
export function placeOf(client: Client, object: unknown): Place | undefined {
  const store = screens.get(client);
  if (!store || typeof object !== 'object' || object === null) return undefined;
  for (const view of store.views) {
    for (const [key, data] of view.shown()) {
      const path = pathTo(data, object, []);
      if (path) return { key, path };
    }
  }
  return undefined;
}


/** The response keys and list indexes from data to an object in it, found by identity. */
export function pathIn(data: unknown, object: unknown): (string | number)[] | undefined {
  return typeof object === 'object' && object !== null ? pathTo(data, object, []) : undefined;
}

export function pathTo(value: unknown, target: object, at: (string | number)[]): (string | number)[] | undefined {
  if (value === target) return at;
  if (typeof value !== 'object' || value === null) return undefined;
  for (const [name, child] of Array.isArray(value) ? value.entries() : Object.entries(value)) {
    const found = typeof child === 'object' && child !== null ? pathTo(child, target, [...at, name]) : undefined;
    if (found) return found;
  }
  return undefined;
}
/** What `startPages()` knows of the feed behind a `Pages` object, as its call site shows it now. */
export interface FeedInfo {
  /** Its pages' keys in load order: page one first. */
  readonly keys: readonly number[];
  readonly hasMore: boolean;
  /** A `{ previous }` feed: `hasMore` is `hasPrevious`, and page one holds the list's end. */
  readonly backward?: boolean;
  /**
   * A `{ previous }` feed whose pages chain by cursors (page one's parameter is no number): an
   * item appended at its end moves no boundary of an earlier page. With offsets it does (each
   * earlier page's offset counts from the end), so those are asked again as for any insert.
   */
  readonly appends?: boolean;
  readonly within?: string;
  readonly list?: string;
  readonly given?: GivenPage;
  /**
   * An insert went into the page with this key: the pages after it are asked again after its next
   * answer to a request sent after the operation tagged `since`, whatever it brings.
   */
  readonly owe?: (page: number, since: number) => void;
}
export let feedOf: (pages: unknown) => FeedInfo | undefined = () => undefined;
export let feedsShowing: (client: Client, first: number) => FeedInfo[] = () => [];
export function setFeedLookup(lookup: typeof feedOf, showing: typeof feedsShowing): void {
  feedOf = lookup;
  feedsShowing = showing;
}

/** What the store of mutations does (optimistic.ts), once `installMutations()` loaded it. */
export interface MutationStore {
  /** A view mounted (it is registered already): checks what the staleness rule asks of it. */
  mounted(client: Client): void;
  /** Whether a mutation asked the key again and no answer from after it is in. */
  owes(client: Client, key: number): boolean;
  /** A view left (it is unregistered and retired already): lets go of what no view shows any more. */
  left(client: Client): void;
  received(client: Client, key: number, result: Received): void;
  answered(client: Client, key: number, result: Received): void;
  fetched(client: Client, key: number, result: Received): void;
  displayed(client: Client, shown: Iterable<readonly [key: number, data: unknown]>): void;
  moved(client: Client): void;
  patch<T>(client: Client, key: number, data: T, shapes?: Readonly<Record<string, NullableShape>>): T;
  patches(client: Client): number;
  outdated(client: Client, key: number, typenames: readonly string[] | undefined, data: unknown, places?: Places): boolean;
  reasking(result: Received): boolean;
  /** Whether a key's data holds an object a remove the server confirmed hides there. */
  removedIn(client: Client, key: number, data: unknown): boolean;
  refill(client: Client, operation: Operation): { data: unknown; kept?: number } | undefined;
  start(client: Client, artifact: OperationArtifact, request: Request): Pending;
  event(client: Client, artifact: OperationArtifact, data: unknown, refetch?: readonly string[], lists?: EventLists, context?: string): void;
  accept(client: Client, result: unknown, options?: AcceptOptions): void;
}

/** The entry and the install call a mutation needs: said by the error of a call that needs the store. */
const MUTATIONS = ['@tactiql/runtime/mutations', 'installMutations()'] as const;

/** The store, for a call that cannot do without it: a mutation, an event that changes the screen, `api.accept()`. */
export function storeFor(call: string): MutationStore {
  if (!features.store) throw notInstalled(call, ...MUTATIONS);
  return features.store;
}

/**
 * The staleness rule: a query or feed page that a view starts to show with data from a
 * request sent before the latest patch of one of its types asks the network for it once (see
 * the store's `mounted`). Registered here; the store, when loaded, checks it.
 */
/** The clients a view has mounted on, once. */
const mountedOn = new WeakSet<Client>();

/** Whether a view has mounted on the client yet: none before a hydration (or the first render) commits. */
export function everMounted(client: Client): boolean {
  return mountedOn.has(client);
}

export function watch(client: Client, view: View): () => void {
  const screen = screenOf(client) as Screen;
  screen.views.add(view);
  mountedOn.add(client);
  // A key a view that left kept, decided, is decided for this one at once (see `refreshStale`):
  // under StrictMode a view shown again mounts, leaves and mounts at once, and the record each
  // leaves must not be swept (a key on screen) before the next one took it over. No such record is
  // kept under a normalized cache (see `retire`): what the view showed and had decided is told by `left`.
  const decided = new Set<number>();
  if (screen.retired.size || screen.left) {
    for (const [key, data] of view.shown()) {
      if (view.loading(key)) continue;
      if (retiredOf(screen, key)?.decided.has(key)) dropRetired(screen, key);
      else if (!screen.left?.has(key) || screen.left.get(key) !== data) continue;
      decided.add(key);
    }
  }
  screen.decided.set(view, decided);
  mountsUnder(client);
  if (features.store) features.store.mounted(client);
  else if (screen.retired.size) checkSoon(screen);
  return () => {
    const shown = [...view.shown()].filter(([key]) => !view.holds?.(key) && !view.loading(key));
    // (Not a key a mutation asked again whose request failed: what it showed is as old as it was, and the next mount asks.)
    const decided = new Set([...(screen.decided.get(view) ?? [])].filter((key) => !features.store?.owes(client, key)));
    screen.views.delete(view);
    screen.decided.delete(view);
    retire(screen, view, shown, decided);
    if (decided.size) {
      if (!screen.left) queueMicrotask(() => (screen.left = undefined));
      screen.left ??= new Map();
      for (const [key, data] of view.shown()) if (decided.has(key) && !view.loading(key)) screen.left.set(key, data);
    }
    // A view that goes away and comes straight back (a remount) keeps its overlays.
    features.store?.left(client);
  };
}

/**
 * Before the store: a view that mounts showing a key a view that left kept takes over what the
 * rule decided for it, and the record goes; nothing is stale before the first patch, so every
 * key it shows is decided (the store's `refreshStale` with no patch).
 */
function checkSoon(screen: Screen): void {
  if (screen.checking) return;
  screen.checking = true;
  setTimeout(() => {
    screen.checking = false;
    if (features.store) return features.store.mounted(screen.client);
    for (const view of [...screen.views]) {
      const decided = screen.decided.get(view);
      if (!decided) continue;
      for (const [key] of view.shown()) {
        if (decided.has(key) || view.loading(key)) continue;
        const record = screen.retired.size ? retiredOf(screen, key) : undefined;
        if (record) dropRetired(screen, key);
        decided.add(key);
      }
    }
  }, 0);
}

/** Before the store: what a result tells of its key (the store's `fresh` with no patch and nothing on the wire). */
function remember(client: Client, key: number, result: Received): Holder {
  const screen = screenOf(client);
  const operation = result.operation;
  if (operation) screen.variables.set(key, { variables: operation.variables as Record<string, unknown> | undefined, document: operation.query });
  const hit = (operation?.context?.meta as { cacheOutcome?: string } | undefined)?.cacheOutcome === 'hit';
  if (!hit && result.data != null && !result.stale && screen.retired.size) dropRetired(screen, key);
  return screen;
}

/** A view received a result for the key (see the store's `received`). */
export function received(client: Client, key: number, result: Received): void {
  if (features.store) return features.store.received(client, key, result);
  const screen = remember(client, key, result);
  if (result.operation) screen.policies.set(key, result.operation.context?.requestPolicy as RequestPolicy | undefined);
}

/** A result of the key came from the network (see the store's `answered`). */
export function answered(client: Client, key: number, result: Received): void {
  if (features.store) return features.store.answered(client, key, result);
  remember(client, key, result);
}

/** A result fetched outside any view (a preload). */
export function fetched(client: Client, key: number, result: Received): void {
  if (features.store) return features.store.fetched(client, key, result);
  remember(client, key, result);
}

/** What views show now: overlays held over older data let go of it (nothing to do before the store). */
export function displayed(client: Client, shown: Iterable<readonly [key: number, data: unknown]>): void {
  features.store?.displayed(client, shown);
}

/** A view moved to other keys: overlays no view needs go (nothing to do before the store). */
export function moved(client: Client): void {
  features.store?.moved(client);
}

/** A key's data with the overlays over it: the data itself before the store, which has none. */
export function patch<T>(client: Client, key: number, data: T, shapes?: Readonly<Record<string, NullableShape>>): T {
  return features.store ? features.store.patch(client, key, data, shapes) : data;
}

/** The ledger tick of the client's latest patch: 0 before any. */
export function patches(client: Client): number {
  return features.store ? features.store.patches(client) : 0;
}

/** Whether a key's data is older than the latest patch of its types: never before the first patch. */
export function outdated(client: Client, key: number, typenames: readonly string[] | undefined, data: unknown, places?: Places): boolean {
  return !!features.store && features.store.outdated(client, key, typenames, data, places);
}

/** Whether a key's data is from before a remove the server confirmed: never before the store. */
export function removedIn(client: Client, key: number, data: unknown): boolean {
  return !!features.store && features.store.removedIn(client, key, data);
}

/** Whether an empty answer is asked again (see the store's `emptyAnswer`, which needs a mutation to have run). */
export function reasking(result: Received): boolean {
  return !!features.store && features.store.reasking(result);
}

/** A mutation starts: its overlays and what it asks again. */
export function start(client: Client, artifact: OperationArtifact, request: Request): Pending {
  return storeFor('a mutation').start(client, artifact, request);
}

/**
 * A subscription's event (or a result from elsewhere): its objects patch what is on screen. One
 * without keyed objects and without `refetch` changes nothing, and needs no store.
 */
export function event(client: Client, artifact: OperationArtifact, data: unknown, refetch?: readonly string[], lists?: EventLists, context?: string): void {
  if (!features.store && !artifact.entities && !refetch?.length) return;
  storeFor(artifact.kind === 'subscription' ? 'a subscription event' : 'a result').event(client, artifact, data, refetch, lists, context);
}
