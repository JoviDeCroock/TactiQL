import { hydrationStream, Provider } from '@tactiql/runtime/react';
import { prerender } from 'react-dom/static';
import { App } from './App';
import { createClient } from './client';
import { allTexts } from './report';

export { requests, setPersistedOperations } from './server';

/**
 * Renders the app to HTML, waiting for every query to resolve: one request's render, with a
 * client of its own (`hydrationStream()` refuses a client another render used). The page is
 * static (the browser renders the app itself), so it has no `<Hydrate>` and nothing is sent.
 */
export async function render(): Promise<string> {
  const html = hydrationStream();
  const { prelude } = await prerender(
    html.wrap(
      <Provider value={createClient()}>
        <App />
      </Provider>,
    ),
  );
  return new Response(prelude.pipeThrough(html.transform)).text();
}

/** Every todo's text, read on the server page by page (`api.pages()`). */
export async function report(): Promise<string> {
  return (await allTexts(createClient())).join(' | ');
}
