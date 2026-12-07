import { Provider } from '@nogql/runtime/preact';
import type { ComponentChildren } from 'preact';
import { client } from './client';
import { QueryBoundary } from './graphql';

/**
 * The urql client, and a QueryBoundary around the app: a first load that fails (offline,
 * rate limited) shows here, and Retry renders the app again, which asks again.
 */
export function Root({ children }: { children: ComponentChildren }) {
  return (
    <Provider value={client}>
      <QueryBoundary
        fallback={(error, retry) => (
          <p role="alert">
            Could not load: {error.message} <button onClick={retry}>Retry</button>
          </p>
        )}
      >
        {children}
      </QueryBoundary>
    </Provider>
  );
}
