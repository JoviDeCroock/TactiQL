import type { ReactNode } from 'react';
import { QueryBoundary } from './graphql';

/**
 * Put it around the app: what shows while queries load for the first time, and what shows
 * when one fails (or anything else below throws). Retry renders the children again, and the
 * queries that failed ask again. Nest more of them to keep a failure local.
 */
export function QueryRoot({ children }: { children: ReactNode }) {
  return (
    <QueryBoundary
      pending={<p>Loading…</p>}
      fallback={(error, retry) => (
        <div role="alert">
          <p>{error.message}</p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
    >
      {children}
    </QueryBoundary>
  );
}
