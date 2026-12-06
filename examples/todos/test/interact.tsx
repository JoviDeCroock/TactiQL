// Runs the app in a DOM and uses it like a person would: the end-to-end test builds this
// next to the server entry and runs it with happy-dom's window installed as the global one.
import { Provider } from '@nogql/runtime/react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { createClient } from '../src/client';
import { requests, subscriptionCount } from '../src/server';

export { requests, setPersistedOperations } from '../src/server';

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
  const root = createRoot(container);
  root.render(
    <Provider value={createClient()}>
      <App />
    </Provider>,
  );
  const text = () => container.textContent ?? '';
  const snapshots: Record<string, string> = {};

  await until(() => text().includes('Write the compiler'), 'the todo list');
  await until(() => subscriptionCount() === 2, 'the subscriptions to start');
  snapshots.loaded = container.innerHTML;

  // Search for something nothing matches yet: the result is an empty list, with no
  // typename in it for the cache to connect to a later mutation.
  const search = container.querySelector<HTMLInputElement>('h2 + input')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setValue.call(search, 'try');
  search.dispatchEvent(new Event('input', { bubbles: true }));
  const searchedTry = () => requests.filter((request) => request.variables?.text === 'try').length;
  await until(() => searchedTry() === 1 && !text().includes('Searching'), 'the empty search');
  snapshots.searched = container.innerHTML;

  // Add a todo: the mutation runs, its result is read, and the subscription hears of it.
  const form = container.querySelector('form')!;
  form.querySelector('input')!.value = '  Try mutations  ';
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await until(() => text().includes('Added “Try mutations” for Ada'), 'the mutation result');
  await until(() => text().includes('1 added, latest:'), 'the subscription event');
  // The search query lists Todo among its typenames, so adding one refetched it.
  await until(() => text().includes('Todo: Try mutations'), 'the search to refetch');
  snapshots.added = container.innerHTML;
  snapshots.searchRequests = String(searchedTry());

  // Toggle the first todo: the list query is refetched with the new status.
  container.querySelector<HTMLInputElement>('ul input[type=checkbox]')!.click();
  await until(() => container.innerHTML.includes('<s>Write the compiler</s>'), 'the toggled todo');
  snapshots.toggled = container.innerHTML;

  root.unmount();
  return snapshots;
}
