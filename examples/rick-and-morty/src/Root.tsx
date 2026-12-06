import { Provider } from '@nogql/runtime/preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { createClient } from './client';
import { ErrorBoundary } from './ErrorBoundary';

/**
 * The urql client, and an error boundary around the app. urql hands a query's failed
 * first load to the next render that asks for it, so Retry starts over with a new client.
 */
export function Root({ fetch, children }: { fetch?: typeof globalThis.fetch; children: ComponentChildren }) {
  const [client, setClient] = useState(() => createClient(fetch));
  return (
    <Provider value={client}>
      <ErrorBoundary onRetry={() => setClient(createClient(fetch))}>{children}</ErrorBoundary>
    </Provider>
  );
}
