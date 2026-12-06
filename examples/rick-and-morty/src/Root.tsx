import { Provider } from '@nogql/runtime/preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { createClient } from './client';
import { ErrorBoundary } from './ErrorBoundary';

/** The urql client, and an error boundary around the app: Retry renders it again, which asks again. */
export function Root({ fetch, children }: { fetch?: typeof globalThis.fetch; children: ComponentChildren }) {
  const [client] = useState(() => createClient(fetch));
  return (
    <Provider value={client}>
      <ErrorBoundary>{children}</ErrorBoundary>
    </Provider>
  );
}
