// Runs the app in a DOM and toggles a todo while the server's answer is held back: the
// end-to-end test builds this with the Vite plugin and runs it with happy-dom's window
// installed as the global one.
import { Provider } from '@tactiql/runtime/preact';
import { render } from 'preact';
import { App } from '../src/App';
import { createClient } from '../src/client';
import { connect } from '../src/graphql';
import { heldResponses, holdResponses, requests } from '../src/server';
import { titleFor, viewer } from '../src/Viewer';

export { requests } from '../src/server';

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}. The page is:\n${document.body.innerHTML}`);
}

export async function interact(): Promise<Record<string, string>> {
  const container = document.createElement('div');
  document.body.append(container);
  // As main.tsx does: the viewer is preloaded before the first render, and a plain
  // function reads it too. The three share one request.
  const client = createClient();
  void connect(client).preload(viewer);
  const title = titleFor(client);
  render(
    <Provider value={client}>
      <App />
    </Provider>,
    container,
  );
  const snapshots: Record<string, string> = {};
  const html = () => container.innerHTML;

  await until(() => html().includes('Write the compiler'), 'the todo list');
  snapshots.loaded = html();
  snapshots.title = await title;
  snapshots.viewerRequests = String(requests.filter((request) => request.query?.includes('query Viewer_viewerQuery')).length);

  const listRequests = () => requests.filter((request) => request.variables?.limit === 3).length;
  const listedBefore = listRequests();
  const release = holdResponses();
  container.querySelector<HTMLInputElement>('ul input[type=checkbox]')!.click();
  await until(() => html().includes('<s>Write the compiler</s>'), 'the optimistic toggle');
  snapshots.optimistic = html();
  await until(() => heldResponses() === 1, 'the held mutation');
  snapshots.heldWhileShown = String(heldResponses());
  release();
  await until(() => listRequests() > listedBefore && heldResponses() === 0, 'the refetched list');
  await until(() => html().includes('<s>Write the compiler</s>'), 'the toggled todo');
  snapshots.toggled = html();

  render(null, container);
  return snapshots;
}
