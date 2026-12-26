import { Component, createContext, h, options, type ComponentChildren } from 'preact';
import { Suspense } from 'preact/compat';
import { useContext, useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { Client } from '@urql/core';
import { Context, useQuery } from '@urql/preact';
import { boundaryRenders, boundaryRetried, createBindings, type BoundaryRenders } from './bindings.ts';
import { followFailures } from './bindings/polling.ts';
import { noClient } from './index.ts';
import { laterStatus, onPartsChange, retryParts, type LaterPart } from './parts.ts';

export { Provider } from '@urql/preact';
export { verifyArguments, verifyHeld } from './guard.ts';
export { connect, defineQuery, definePages } from './client.ts';
export { temporaryId } from './index.ts';
export { FeedError, QueryError } from './errors.ts';
export type { FeedFailure } from './errors.ts';
export { isTemporaryKey } from './again.ts';
import { againTarget, createAgain } from './again.ts';
export type {
  AcceptOptions,
  Api,
  Client,
  ConnectOptions,
  EntityRef,
  FetchOptions,
  PreloadOptions,
  Insert,
  RemoveFrom,
  ListRead,
  FeedPages,
  FeedRead,
  RequestCause,
  RequestReason,
  RequestTag,
  MutationOptions,
  OperationArtifact,
  Pages,
  PreviousPages,
  PagesOptions,
  QueryErrorEntry,
  QueryOptions,
  RefetchOptions,
  StreamOptions,
  SubscriptionOptions,
  WatchState,
  Watching,
} from './index.ts';

declare const process: { env: { NODE_ENV?: string } };

/** Preact's option hooks under their mangled names: `_render`, `_commit` (as preact/hooks uses them). */
type Hooks = typeof options & { __r?: (vnode: unknown) => void; __c?: (vnode: unknown, queue: unknown[]) => void };

let rendering = false;
if (process.env.NODE_ENV !== 'production') {
  // A component renders from `_render` until its vnode is diffed; preact/hooks tracks
  // the current component the same way.
  const hooks = options as Hooks;
  const beforeRender = hooks.__r;
  hooks.__r = (vnode) => {
    rendering = true;
    beforeRender?.(vnode);
  };
  const diffed = hooks.diffed;
  hooks.diffed = (vnode) => {
    rendering = false;
    diffed?.(vnode);
  };
  const commit = hooks.__c;
  hooks.__c = (vnode, queue) => {
    rendering = false;
    commit?.(vnode, queue);
  };
}

/** The client of the Provider above, or a tactiql error naming the fix (urql's own `useClient` throws only in development, and says less). */
function useClient(entry: string): Client {
  const client = useContext(Context) as Client | undefined;
  if (typeof client?.executeRequestOperation !== 'function') throw noClient(entry, 'preact');
  return client;
}

/** The renders of the `QueryBoundary` above (see `BoundaryRenders`). */
const BoundaryContext = createContext<BoundaryRenders | undefined>(undefined);

const bindings = createBindings({
  useQuery,
  useClient,
  useBoundary: () => useContext(BoundaryContext),
  useState,
  useEffect,
  useLayoutEffect,
  isRendering: () => rendering,
  // @urql/preact's Suspense mode cannot serve two components reading one request. While
  // the request loads, its `useQuery` hands every component the same suspending source
  // (kept in a module-wide map by request key), and that source keeps a single `resolve`
  // for the promise it throws: each component that suspends replaces the previous
  // one's, so only the last promise ever settles. Preact shows a boundary's fallback
  // until every promise thrown under it settles; the first reader's never does. A reader
  // that never commits also leaves its source in the map, where a later reader of the
  // same request picks it up, even under another client, and refetch never reaches it.
  // Without Suspense mode the hook does neither: `startQuery` suspends by itself, with
  // one promise per request that every reader waiting for it shares.
  suspense: false,
});
export const { startQuery, startMutation, startSubscription, startPages, useAction } = bindings;
/** `refetch`, `errorsOf`, `isStale` and `isRefreshing` of what `startQuery(todo)` returned are of its own query (see `againTarget`). */
export const refetch: typeof bindings.refetch = (target, options) => bindings.refetch(againTarget(target), options);
export const errorsOf: typeof bindings.errorsOf = (target) => bindings.errorsOf(againTarget(target));
export const isStale: typeof bindings.isStale = (target) => bindings.isStale(againTarget(target));
export const isRefreshing: typeof bindings.isRefreshing = (target) => bindings.isRefreshing(againTarget(target));

/** `startQuery(todo)` as compiled: the object again by its key, waiting on this client's overlays while its key is temporary (see again.ts). */
export const again = createAgain(useClient, { useState, useLayoutEffect });

export interface QueryBoundaryProps {
  children?: ComponentChildren;
  /** Shown while a query below loads for the first time (the `Suspense` fallback). */
  pending?: ComponentChildren;
  /**
   * Shown when something below throws: a query whose first load failed, or any other
   * error. `retry` renders the children again, and the queries that failed ask again.
   */
  fallback: ComponentChildren | ((error: Error, retry: () => void) => ComponentChildren);
}

/**
 * `Suspense` and an error boundary in one: put it above the components that start
 * queries. Every error below is handled here, query errors and others alike.
 */
export class QueryBoundary extends Component<QueryBoundaryProps, { error: Error | undefined; attempt: number }> {
  override state = { error: undefined as Error | undefined, attempt: 0 };
  static getDerivedStateFromError(thrown: unknown) {
    return { error: thrown instanceof Error ? thrown : new Error(String(thrown)) };
  }
  retry = () => {
    boundaryRetried();
    this.setState(({ attempt }) => ({ error: undefined, attempt: attempt + 1 }));
  };
  /** The client above, from urql's `Provider` (or `<Hydrate>`): an error belongs to the client it came from. */
  static override contextType = Context;
  /**
   * Its renders: each settles what the call sites suspended below wait for, so Preact renders them
   * with the props this render gave them (a reader whose arguments changed asks for the new ones at
   * once). A plain `Suspense` renders them again only once their request answered.
   */
  protected renders = boundaryRenders();
  /** The error shown, and the client above when it came. */
  private shown: { error: Error; client: unknown } | undefined;
  /** Whether the error shown came from another client than the one above now (the Provider's client changed). */
  protected otherClients(error: Error | undefined): boolean {
    if (!error) return false;
    if (this.shown?.error !== error) this.shown = { error, client: this.context };
    return this.shown.client !== this.context;
  }
  /** Goes on polling for a first load that failed with a `pollInterval`, and retries once it answers. */
  private follow = followFailures(() => this.retry());
  override componentDidMount() {
    this.follow(this.state.error);
  }
  override componentWillUnmount() {
    this.follow(undefined);
  }
  override componentDidUpdate() {
    this.follow(this.state.error);
    // Under another client the tree starts over (it rendered anew already, see `render`): the old client's error goes.
    if (this.otherClients(this.state.error)) this.setState(({ attempt }) => ({ error: undefined, attempt: attempt + 1 }));
  }
  override render() {
    const { error, attempt } = this.state;
    const { fallback, pending, children } = this.props;
    const moved = this.otherClients(error);
    if (error && !moved) return typeof fallback === 'function' ? fallback(error, this.retry) : fallback;
    this.renders.rendered();
    // A new key mounts the children anew on a retry, and under another client.
    return h(BoundaryContext.Provider, { value: this.renders }, h(Suspense, { key: moved ? attempt + 1 : attempt, fallback: pending ?? null }, children));
  }
}

/** The errors a `<Later>`'s parts failed with (thrown by `PartsGate`), as against an error of its children. */
const partFailures = new WeakSet<Error>();
const failedPart = (error: Error): Error => (partFailures.add(error), error);

/**
 * What a `<Later>` renders inside its `Suspense`: its children once the parts they read are
 * in, `pending` while they are on their way, and it throws to the `<Later>` when the response
 * ended without them (see parts.ts). While pending it listens to the responses in parts: what
 * ends one may change nothing its parent reads (see `onPartsChange`).
 */
function PartsGate({ parts, pending, left, children }: { parts: readonly LaterPart[] | undefined; pending: ComponentChildren; left: (client: Client) => boolean; children?: ComponentChildren }) {
  const status = laterStatus(parts, left);
  const [, changed] = useState(0);
  useEffect(() => {
    if (status.status !== 'pending') return;
    const check = () => {
      if (laterStatus(parts, left).status !== 'pending') changed((count) => count + 1);
    };
    const stop = onPartsChange(check);
    check();
    return stop;
  }, [parts, left, status.status]);
  if (status.status === 'failed') throw failedPart(status.error);
  return (status.status === 'pending' ? (pending ?? null) : (children ?? null)) as never;
}

/**
 * `<Later>`: a `QueryBoundary` whose children's data may arrive after the rest of the
 * response (`@defer`). Its props are the boundary's. The compiler gives it the objects its
 * children are passed and the fields their parts bring (`$parts`); it shows `pending` until
 * those are in, and `fallback(error, retry)` when the response ended without them. `retry`
 * asks the query again, and the children show once its response is complete.
 */
export class Later extends QueryBoundary {
  /** The clients that were above it (urql's `Provider`): a failure under data of one that left is not this client's (see `laterStatus`). */
  private above = new WeakSet<object>();
  private left = (client: Client) => client !== this.context && this.above.has(client);
  override retry = () => {
    retryParts((this.props as { $parts?: readonly LaterPart[] }).$parts);
    boundaryRetried();
    this.setState(({ attempt }) => ({ error: undefined, attempt: attempt + 1 }));
  };
  /**
   * New data with the part (an answer the app asked for, `refetch()`, or one its cache wrote)
   * ends the fallback of a part that failed: it was for data without the part.
   */
  override componentDidUpdate(previous?: Readonly<QueryBoundaryProps>) {
    super.componentDidUpdate();
    const { error } = this.state;
    const parts = (this.props as { $parts?: readonly LaterPart[] }).$parts;
    if (!error || !partFailures.has(error) || parts === (previous as { $parts?: readonly LaterPart[] } | undefined)?.$parts) return;
    if (laterStatus(parts, this.left).status !== 'failed') this.setState(({ attempt }) => ({ error: undefined, attempt: attempt + 1 }));
  }
  override render() {
    const { error, attempt } = this.state;
    const { fallback, pending, children } = this.props;
    // A part's failure under another client (the Provider's changed) goes, as a boundary's does: its children start over.
    if (typeof this.context === 'object' && this.context) this.above.add(this.context);
    const moved = this.otherClients(error);
    if (error && !moved) return typeof fallback === 'function' ? fallback(error, this.retry) : fallback;
    const parts = (this.props as { $parts?: readonly LaterPart[] }).$parts;
    this.renders.rendered();
    return h(BoundaryContext.Provider, { value: this.renders }, h(Suspense, { key: moved ? attempt + 1 : attempt, fallback: pending ?? null }, h(PartsGate, { parts, pending, left: this.left }, children)));
  }
}
