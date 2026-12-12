import { Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { App } from './App';
import { createClient } from './client';
import { allTexts } from './report';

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

/** Every todo's text, read on the server page by page (`api.pages()`). */
export async function report(): Promise<string> {
  return (await allTexts(createClient())).join(' | ');
}
