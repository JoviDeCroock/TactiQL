import { options } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import { useClient, useQuery } from '@urql/preact';
import { createBindings } from './bindings.ts';

export { Provider } from '@urql/preact';
export { verifyArguments } from './guard.ts';
export { connect, defineQuery } from './client.ts';
export type {
  Api,
  Client,
  FetchOptions,
  MutationOptions,
  OperationArtifact,
  Pages,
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

export const { startQuery, startMutation, startSubscription, startPages, refetch } = createBindings({
  useQuery,
  useClient,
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
