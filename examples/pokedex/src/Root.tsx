import { Provider } from '@tactiql/runtime/react';
import { useState, type ReactNode } from 'react';
import { createClient } from './client';
import { QueryBoundary } from './graphql';

/**
 * The urql client, and a QueryBoundary around the app: a first load that fails (offline,
 * rate limited) shows here, and Retry renders the app again, which asks again.
 */
export function Root({ fetch, cache, children }: { fetch?: typeof globalThis.fetch; cache?: 'document' | 'graphcache'; children: ReactNode }) {
  const [client] = useState(() => createClient(fetch, { cache }));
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
