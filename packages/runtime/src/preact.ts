import { options } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import { useClient, useQuery } from '@urql/preact';
import { createBindings } from './bindings.ts';

export { Provider } from '@urql/preact';
export type { MutationOptions, OperationArtifact, Pages, QueryOptions, RefetchOptions, SubscriptionOptions } from './index.ts';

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
  // Layout effects do nothing on the server, where React 18 warns about them.
  useLayoutEffect: typeof document === 'undefined' ? useEffect : useLayoutEffect,
  isRendering: () => rendering,
});
