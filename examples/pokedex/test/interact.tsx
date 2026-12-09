// Runs the app in a DOM against recorded responses and uses it like a person would. The
// end-to-end test builds this with the Vite plugin and runs it with happy-dom's window
// installed as the global one.
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { Root } from '../src/Root';
import { recordedFetch } from './recorded';
import recordings from './recordings.json';

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}. The page is:\n${document.body.innerHTML}`);
}

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const button = (container: Element, label: string) =>
  [...container.querySelectorAll('button')].find((element) => element.textContent?.includes(label))!;

export async function interact(cache: 'document' | 'graphcache' = 'document'): Promise<Record<string, unknown>> {
  const recorded = recordedFetch(recordings);
  const container = document.createElement('div');
  document.body.append(container);
  // The error boundary shows the failed load; React need not log it too.
  const root = createRoot(container, { onCaughtError: () => {} });
  const text = () => container.textContent ?? '';
  const cards = () => container.querySelectorAll('main > ul.grid > li').length;
  const snapshots: Record<string, unknown> = {};

  // Offline at first: the error boundary shows, and Retry loads the page.
  recorded.goOffline(1);
  root.render(
    <Root fetch={recorded.fetch} cache={cache}>
      <App />
    </Root>,
  );
  await until(() => text().includes('Retry'), 'the error boundary');
  snapshots.offline = text();
  button(container, 'Retry').click();
  await until(() => text().includes('bulbasaur') && text().includes('fire ('), 'the first page and the types');
  snapshots.cards = cards();
  snapshots.types = [...container.querySelectorAll('option')].map((option) => option.textContent).slice(0, 4);

  // Infinite scroll: the button at the end loads the next page (the test clicks it).
  button(container, 'More').click();
  await until(() => cards() === 48, 'the second page');
  snapshots.twoPages = cards();

  // Search by name, then filter by type: the `where` input object changes, the list starts over.
  const form = container.querySelector('form')!;
  form.querySelector('input')!.value = 'char';
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await until(() => text().includes('charizard') && !text().includes('bulbasaur'), 'the search');
  snapshots.searched = cards();
  const type = container.querySelector('select')!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(type, 'fire');
  type.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => !text().includes('charjabug'), 'the fire filter');
  snapshots.fire = [...container.querySelectorAll('main > ul.grid > li')].map((card) => card.querySelector('.open')!.textContent);

  // Open the details of one, put it in the team, and follow its evolution chain.
  button(container, 'charmander').click();
  await until(() => text().includes('blaze'), 'the details of charmander');
  snapshots.details = container.querySelector('article')!.textContent;
  container.querySelector<HTMLButtonElement>('main > ul.grid > li button:last-child')!.click();
  await until(() => container.querySelectorAll('aside ul.grid > li').length === 1, 'the team');
  snapshots.team = container.querySelector('aside')!.textContent;
  button(container.querySelector('.evolution')!, 'charmeleon').click();
  await until(() => container.querySelector('article h2')?.textContent?.includes('charmeleon') === true, 'the details of charmeleon');
  snapshots.evolved = container.querySelector('article h2')!.textContent;

  snapshots.requests = recorded.requests;
  root.unmount();
  return snapshots;
}
