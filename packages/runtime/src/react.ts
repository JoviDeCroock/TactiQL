import * as React from 'react';
import { Component, Suspense, createElement, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Client } from '@urql/core';
import { Context, useQuery } from 'urql';
import { boundaryRetried, createBindings } from './bindings.ts';
import { followFailures } from './bindings/polling.ts';
import { noClient } from './index.ts';
import { laterStatus, onPartsChange, partsSettled, retryParts, type LaterPart } from './parts.ts';
// `@tactiql/next` puts Next.js's `useServerInsertedHTML` here (see `insert-html.ts`).
import { useInsertHTML } from '@tactiql/runtime/insert-html';
import { HtmlStreamContext } from './html-stream-context.ts';
import { serverClient } from './html-stream.ts';

export { Provider } from 'urql';
export { verifyArguments, verifyHeld } from './guard.ts';
export { connect, defineQuery, definePages } from './client.ts';
export { temporaryId } from './index.ts';
export { FeedError, QueryError } from './errors.ts';
export type { FeedFailure } from './errors.ts';
export { isTemporaryKey } from './again.ts';
import { againTarget, createAgain } from './again.ts';
export type { HydrateProps } from './hydrate.ts';
export { Hydrate, hydrationStream, type HydrationStream, type HydrationStreamOptions, type PipeDestination } from './html-stream.ts';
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

interface Dispatcher {
  useState?: unknown;
  useEffect?: unknown;
}

/** React's shared internals: 19 names them one way, 18 another. Only read in development. */
const internals = React as unknown as Record<string, { H?: Dispatcher | null; ReactCurrentDispatcher?: { current: Dispatcher | null } } | undefined>;

/**
 * Whether a component is rendering: React sets a hooks dispatcher while it does, and
 * outside of rendering none, or one whose hooks all throw (the same function).
 */
function isRendering(): boolean {
  const shared = internals.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ??
    internals.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const dispatcher = shared && ('H' in shared ? shared.H : shared.ReactCurrentDispatcher?.current);
  return !!dispatcher && dispatcher.useState !== dispatcher.useEffect;
}

const subscribeNever = () => () => {};
// Layout effects never run on the server, where React 18 warns about them.
const useCommit = typeof document === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Whether this render hydrates the server's HTML, or runs on the server: React reads the server snapshot then. The
 * component keeps that answer as its snapshot. One that went back to false once hydrated had React render the component
 * again at once, which is an update to each `Suspense` below that waits to be hydrated: React 18 throws its server HTML
 * away (#421), React 19 renders the component once more for each. Who shows something else after the hydrating render
 * asks for one itself.
 */
function useHydrating(): boolean {
  const [kept] = useState(() => ({ server: false, committed: false }));
  const server = useSyncExternalStore(subscribeNever, () => kept.server, () => (kept.server = true));
  useCommit(() => void (kept.committed = true), [kept]);
  return server && !kept.committed;
}

/**
 * The client of the Provider above, or a tactiql error naming the fix (urql's own `useClient`
 * throws only in development, and says less). On a server, a client serves one request's
 * render through `hydrationStream()` only (see `serverClient`).
 */
function useClient(entry: string): Client {
  const client = React.useContext(Context) as Client | undefined;
  const scope = React.useContext(HtmlStreamContext);
  const insert = useInsertHTML();
  if (typeof client?.executeRequestOperation !== 'function') throw noClient(entry, 'react');
  if (typeof window === 'undefined') serverClient(client, scope, insert, entry);
  return client;
}

const bindings = createBindings({
  useQuery,
  useClient,
  useState,
  useEffect,
  useLayoutEffect: useCommit,
  isRendering,
  useHydrating,
  // `<Later>` suspends on a server that streams, and `<Hydrate>` sends each part with its HTML.
  streamsOnServer: true,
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
  children?: ReactNode;
  /** Shown while a query below loads for the first time (the `Suspense` fallback). */
  pending?: ReactNode;
  /**
   * Shown when something below throws: a query whose first load failed, or any other
   * error. `retry` renders the children again, and the queries that failed ask again.
   */
  fallback: ReactNode | ((error: Error, retry: () => void) => ReactNode);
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
  override render(): ReactNode {
    const { error, attempt } = this.state;
    const { fallback, pending, children } = this.props;
    const moved = this.otherClients(error);
    if (error && !moved) return typeof fallback === 'function' ? fallback(error, this.retry) : fallback;
    // A new key mounts the children anew on a retry, and under another client.
    return createElement(Suspense, { key: moved ? attempt + 1 : attempt, fallback: pending ?? null }, children);
  }
}

/** The errors a `<Later>`'s parts failed with (thrown by `PartsGate`), as against an error of its children. */
const partFailures = new WeakSet<Error>();
const failedPart = (error: Error): Error => (partFailures.add(error), error);

/**
 * What a `<Later>` renders inside its `Suspense`: its children once the parts they read are
 * in, `pending` while they are on their way, and it throws to the `<Later>` when the response
 * ended without them (see parts.ts), which renders its fallback. While pending it listens to
 * the responses in parts: what ends one may change nothing its parent reads (see
 * `onPartsChange`). On a server that streams (`connect({ stream: true })`) it suspends
 * instead: the renderer streams `pending` with the rest of the page, and the part's HTML once
 * it came. A failed part on a server renders the fallback here, inside the `Suspense` (a
 * server has no error boundaries), and so does the browser while it hydrates that HTML, for as
 * long as the part stays failed: the two match. `retry` is the `<Later>`'s either way.
 */
function PartsGate({ parts, pending, left, fallback, retry, children }: { parts: readonly LaterPart[] | undefined; pending: ReactNode; left: (client: Client) => boolean; fallback: QueryBoundaryProps['fallback']; retry: () => void; children?: ReactNode }) {
  const status = laterStatus(parts, left);
  const [, changed] = useState(0);
  const serverHTML = useHydrating();
  const [kept] = useState(() => ({ inPlace: false }));
  useEffect(() => {
    if (status.status !== 'pending') return;
    const check = () => {
      if (laterStatus(parts, left).status !== 'pending') changed((count) => count + 1);
    };
    const stop = onPartsChange(check);
    check();
    return stop;
  }, [parts, left, status.status]);
  if (status.status !== 'failed') kept.inPlace = false;
  else if (serverHTML || kept.inPlace) {
    kept.inPlace = true;
    return (typeof fallback === 'function' ? fallback(status.error, retry) : fallback) as never;
  } else throw failedPart(status.error);
  if (status.status === 'pending' && parts && typeof window === 'undefined') throw partsSettled(parts, left);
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
  override render(): ReactNode {
    const { error, attempt } = this.state;
    const { fallback, pending, children } = this.props;
    // A part's failure under another client (the Provider's changed) goes, as a boundary's does: its children start over.
    if (typeof this.context === 'object' && this.context) this.above.add(this.context);
    const moved = this.otherClients(error);
    if (error && !moved) return typeof fallback === 'function' ? fallback(error, this.retry) : fallback;
    const parts = (this.props as { $parts?: readonly LaterPart[] }).$parts;
    return createElement(Suspense, { key: moved ? attempt + 1 : attempt, fallback: pending ?? null }, createElement(PartsGate, { parts, pending, left: this.left, fallback, retry: this.retry }, children));
  }
}
