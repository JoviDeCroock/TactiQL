// Runs the app in a DOM against recorded responses and uses it like a person would. The
// end-to-end test builds this with the Vite plugin and runs it with happy-dom's window
// installed as the global one.
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { Root } from '../src/Root';
import { recordedFetch } from './recorded';
import recordings from './recordings.json';

async function until(condition: () => boolean, what: string, requests: string[]): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}. The requests were ${JSON.stringify(requests)}, and the page is:\n${document.body.innerHTML}`);
}

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const button = (container: Element, label: string) =>
  [...container.querySelectorAll('button')].find((element) => element.textContent?.includes(label))!;

export async function interact(): Promise<Record<string, unknown>> {
  const recorded = recordedFetch(recordings);
  const container = document.createElement('div');
  document.body.append(container);
  // The error boundary shows the failed load; React need not log it too.
  const root = createRoot(container, { onCaughtError: () => {} });
  const text = () => container.textContent ?? '';
  const snapshots: Record<string, unknown> = {};

  // Offline at first: the error boundary shows, and Retry loads the page.
  recorded.goOffline(1);
  root.render(
    <Root fetch={recorded.fetch}>
      <App />
    </Root>,
  );
  await until(() => text().includes('Retry'), 'the error boundary', recorded.requests);
  snapshots.offline = text();
  button(container, 'Retry').click();
  await until(() => text().includes('Belgium') && text().includes('Oceania'), 'the continents and the countries of Europe', recorded.requests);
  snapshots.loaded = container.innerHTML;

  type(container.querySelector('input')!, 'bel');
  await until(() => !text().includes('France'), 'the search', recorded.requests);
  snapshots.searched = text();

  button(container, 'Belgium').click();
  await until(() => text().includes('Brussels'), 'the details of Belgium', recorded.requests);
  snapshots.details = container.querySelector('section')!.textContent;

  type(container.querySelector('input')!, '');
  button(container, 'Oceania').click();
  await until(() => text().includes('Fiji'), 'the countries of Oceania', recorded.requests);
  snapshots.oceania = text();

  snapshots.requests = recorded.requests;
  root.unmount();
  return snapshots;
}
