/**
 * `@tactiql/runtime/react` in React Server Components (the `react-server` export condition):
 * server components have no hooks and no state. They run definitions with
 * `await api.fetch(definition, arg)` and render client components, which run the hooks.
 */
import { createElement, type ReactNode } from 'react';
import { Later as BoundaryLater } from './boundary-client.ts';
import { laterStatus, partsSettled, type LaterPart } from './parts.ts';
export { connect, defineQuery, definePages } from './client.ts';
export { verifyArguments } from './guard.ts';
export { temporaryId } from './index.ts';
export { FeedError, QueryError } from './errors.ts';
export type { FeedFailure } from './errors.ts';
export { Hydrate } from './hydrate.ts';
export { QueryBoundary, Provider } from './boundary-client.ts';

interface LaterProps {
  pending?: ReactNode;
  fallback: ReactNode;
  children?: ReactNode;
  /** What the compiler gives it: the objects its children are passed, and the fields their parts bring (see parts.ts). */
  $parts?: readonly LaterPart[];
}

/**
 * `<Later>` in a server component: the client component's `Suspense` and error boundary,
 * around its children rendered once their parts are in. On a server that streams (see
 * `connect({ stream })`) `api.fetch` answers with the first part: the children wait here for
 * the part (their objects get its fields), and React streams them after the rest of the page,
 * `pending` meanwhile. A part that failed renders `fallback` in their place, in the HTML and
 * in the payload alike (`retry` is no server component's: give a node).
 */
export function Later({ $parts, ...props }: LaterProps): ReactNode {
  if (!$parts?.length) return createElement(BoundaryLater, props as never);
  return createElement(BoundaryLater, { ...props, children: createElement(LaterParts, { parts: $parts, fallback: props.fallback }, props.children) } as never);
}

/** The children of a server component's `<Later>`, once their parts are in (see `Later`). */
async function LaterParts({ parts, fallback, children }: { parts: readonly LaterPart[]; fallback: ReactNode; children?: ReactNode }): Promise<ReactNode> {
  if (laterStatus(parts).status === 'pending') await partsSettled(parts);
  const status = laterStatus(parts);
  if (status.status === 'failed') return typeof fallback === 'function' ? (fallback as (error: Error, retry: () => void) => ReactNode)(status.error, () => {}) : fallback;
  return children ?? null;
}

/** What every hook of the bindings is in a server component: an error that says what to do instead. */
function serverOnly(name: string): () => never {
  return () => {
    throw new Error(
      `tactiql: ${name}() runs in a client component, and this is a server component (React Server Components have no hooks). ` +
        "In a server component, await api.fetch(definition, arg) with const api = getApi() (React's cache(() => connect({ url }))), " +
        "and pass the data on as props; or move the read into a component of a module that starts with 'use client'.",
    );
  };
}

export const startQuery = serverOnly('startQuery');
export const startPages = serverOnly('startPages');
export const startMutation = serverOnly('startMutation');
export const startSubscription = serverOnly('startSubscription');
export const useAction = serverOnly('useAction');
export const refetch = serverOnly('refetch');
export const errorsOf = serverOnly('errorsOf');
export const isStale = serverOnly('isStale');
export const isRefreshing = serverOnly('isRefreshing');
