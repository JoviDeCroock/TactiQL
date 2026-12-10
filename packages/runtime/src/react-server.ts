/**
 * `@nogql/runtime/react` in React Server Components (the `react-server` export condition):
 * server components have no hooks and no state. They run definitions with
 * `await api.fetch(definition, arg)` and render client components, which run the hooks.
 */
export { connect, defineQuery, definePages } from './client.ts';
export { verifyArguments } from './guard.ts';
export { temporaryId } from './index.ts';
export { FeedError, QueryError } from './errors.ts';
export type { FeedFailure } from './errors.ts';
export { Hydrate } from './hydrate.ts';
export { Later, QueryBoundary, Provider } from './boundary-client.ts';

/** What every hook of the bindings is in a server component: an error that says what to do instead. */
function serverOnly(name: string): () => never {
  return () => {
    throw new Error(
      `nogql: ${name}() runs in a client component, and this is a server component (React Server Components have no hooks). ` +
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
