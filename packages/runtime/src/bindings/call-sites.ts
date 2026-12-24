/**
 * What a call site keeps: a `startQuery()` call site's request and the last data it showed on each
 * client, the keys it holds for the screen, its query's context, and what `useAction` keeps.
 */
import type { Client, CombinedError, DocumentInput, Operation, OperationContext, OperationResult } from '@urql/core';
import { type OperationArtifact, type QueryErrorEntry, type QueryOptions, withTypenames } from '../index.ts';
import { holdOnScreen } from '../ledger.ts';
import type { Moment } from './failures.ts';

/** What `useAction` keeps across renders. */
export interface ActionSite {
  action: (...args: never[]) => Promise<unknown>;
  running: number;
  mounted: boolean;
  run: ((...args: never[]) => Promise<unknown>) | undefined;
}

/** A request started because the hook had no result for the current variables. */
export interface Awaited {
  promise: Promise<void>;
  result: OperationResult | undefined;
  /** A response in parts is read here until it is complete or a reader of the call site takes over (see `firstPart`). */
  stop?: () => void;
  /** When its failure was first handed out here, if it failed: it is held from then (see `moment`). */
  failed?: Moment;
  /**
   * What the cache kept of a response in parts left midway, or a feed's restored first page: handed
   * out until the request's answer is the entry's result (see `awaitResult`).
   */
  kept?: OperationResult;
}

/**
 * The client a call site's request was made for, in the context urql copies into every
 * operation of it: urql's hook carries the previous client's result over when its client
 * changes (the state of a `Provider` switch merges with it), and this tells it apart.
 */
const CLIENT = Symbol('tactiql.client');

/** The client an operation's context names (see `CLIENT`), if it names one. */
export const clientOf = (operation: Operation | undefined): Client | undefined =>
  (operation?.context as { [CLIENT]?: Client } | undefined)?.[CLIENT];

/**
 * One context per client, artifact, request policy and Suspense mode: urql restarts a
 * query whose context object changes.
 */
const queryContexts = new WeakMap<Client, WeakMap<OperationArtifact, Map<string, Partial<OperationContext>>>>();

export function queryContext(client: Client, artifact: OperationArtifact, requestPolicy?: QueryOptions['requestPolicy'], suspense = true): Partial<OperationContext> {
  let byArtifact = queryContexts.get(client);
  if (!byArtifact) queryContexts.set(client, (byArtifact = new WeakMap()));
  let byPolicy = byArtifact.get(artifact);
  if (!byPolicy) byArtifact.set(artifact, (byPolicy = new Map()));
  const id = `${suspense} ${requestPolicy ?? ''}`;
  let context = byPolicy.get(id);
  if (!context) {
    context = withTypenames(artifact, requestPolicy ? { suspense, requestPolicy, [CLIENT]: client } : { suspense, [CLIENT]: client })!;
    byPolicy.set(id, context);
  }
  return context;
}

/** What holds a key of a call site for the screen (see `QuerySite.holders`). */
interface KeyHolder {
  live: boolean;
  readonly request: { readonly key: number };
  /** Lets go of its registration (`holdOnScreen`). */
  release: () => void;
}

/** The call site's holder of the key on the client, registered on first use. */
export function holderOf(site: QuerySite, client: Client, key: number): KeyHolder {
  site.holders ??= new WeakMap();
  let byKey = site.holders.get(client);
  if (!byKey) site.holders.set(client, (byKey = new Map()));
  let holder = byKey.get(key);
  if (!holder) {
    const made: KeyHolder = { live: site.live && site.request?.client === client && site.request.key === key, request: { key }, release: () => {} };
    made.release = holdOnScreen(client, made);
    byKey.set(key, (holder = made));
  }
  return holder;
}

/** The call site no longer holds the key: its query of the key is let go of. */
export function letGoOfKey(site: QuerySite, client: Client, key: number): void {
  const byKey = site.holders?.get(client);
  byKey?.get(key)?.release();
  byKey?.delete(key);
}

/** A request `refetch` can run again. */
export interface Fetch {
  artifact: OperationArtifact;
  client: Client;
  query: DocumentInput;
  variables: Record<string, unknown>;
  key: number;
  context: Partial<OperationContext>;
}

/**
 * A `startQuery()` call site across clients: what it remembers on each client it rendered
 * with since its last commit, and the one on screen. Everything it remembers belongs to
 * one client: rendered under another (a `Provider` switch: logging out and in as someone
 * else), it starts from nothing there, and once that render commits the others are dropped.
 */
export interface QueryOwner {
  byClient: Map<Client, QuerySite>;
  /** The site of the render committed last. */
  current: QuerySite | undefined;
}

/** A `startQuery()` call site on one client: what it asks for now, and the last data it showed. */
export interface QuerySite {
  /** The call site this is part of, on this client. */
  owner: QueryOwner;
  /** Committed and not unmounted since. */
  live: boolean;
  /**
   * The request of the render committed last: what is on screen. A render that is not
   * committed (a pending React transition) does not change it.
   */
  request: Fetch | undefined;
  /**
   * The data of the latest result that had some, and the request it belongs to. Set while
   * rendering, so it may belong to a render that is not committed (a pending transition).
   */
  good: Snapshot | undefined;
  /** `good` as of the render committed last: what is on screen. */
  shown: Snapshot | undefined;
  /** What a skipped query hands out: its root with nothing selected. */
  empty: object | undefined;
  /** The latest result of the request on screen, and whether it is being refreshed. */
  last: object | undefined;
  loading: boolean;
  /** What `isRefreshing` said of the data the last render handed out: the call site renders again when it changes. */
  refreshing: boolean;
  /**
   * The request the call site mounted with while its client was hydrating (no query on it
   * had committed yet): `cache-and-network` and `network-only`, the call's or the client's,
   * read it as `cache-first`. Cleared when the variables change; a site made for another
   * client (see `QueryOwner`) is not hydrating.
   */
  hydrating: number | undefined;
  /**
   * Per client, a holder of each key the call site's queries hold for the screen (see
   * `holdOnScreen`): the request committed last is live; one whose variables changed is not,
   * from the commit that left it until the passive cleanup lets go of its query.
   */
  holders?: WeakMap<Client, Map<number, KeyHolder>>;
  /** What was handed out of `good`: the data with any optimistic overlays applied. */
  handed: unknown;
  /** Renders the call site again, when overlays change what it shows. */
  update(): void;
  /** The latest answer from the network a held call site heard of (see `held` in `query`). */
  heard?: OperationResult | undefined;
}

/** Data a call site received: the request it belongs to, and the errors of the result it came with. */
export interface Snapshot {
  key: number;
  /** Always an object: a result without data is a failure, or not in yet (see `answerOf`). */
  data: object;
  /** The variables it was fetched with, which the development guard compares reads with. */
  variables: Record<string, unknown>;
  errors: readonly QueryErrorEntry[];
  /** The error the result came with (a query with `partial: true` shows such data). */
  error?: CombinedError | undefined;
  /** From a response still arriving in parts (`hasNext`): a first load shows them as they come (see parts.ts). */
  open?: boolean;
}

/** Data `startQuery()` handed out: the call sites that showed it, and the request it came from (none when it was skipped). */
export interface Root {
  sites: Set<QuerySite>;
  request: Fetch | undefined;
}

/** What `errorsOf`, `isStale` and `isRefreshing` say about data `startQuery()` handed out. */
export interface Handed {
  errors: readonly QueryErrorEntry[];
  stale: boolean;
  refreshing: boolean;
}
