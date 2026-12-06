import { Provider } from '@nogql/runtime/react';
import { prerender } from 'react-dom/static';
import { App } from './App';
import { createClient } from './client';

export { requests, setPersistedOperations } from './server';

/** Renders the app to HTML, waiting for every query to resolve. */
export async function render(): Promise<string> {
  const { prelude } = await prerender(
    <Provider value={createClient()}>
      <App />
    </Provider>,
  );
  return new Response(prelude).text();
}
