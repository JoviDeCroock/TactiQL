// Runs the app in a DOM and uses it like a person would: the end-to-end test builds this
// next to the server entry and runs it with happy-dom's window installed as the global one.
import { Provider } from '@tactiql/runtime/react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/App';
import { createClient } from '../src/client';
import { heldResponses, holdResponses, renameTodo, requests, subscriptionCount } from '../src/server';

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
  // LatestTodo's two calls have equal arguments: one stream.
  await until(() => subscriptionCount() === 1, 'the subscription to start');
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

  // Toggle the first todo while the server's answer is held back: the optimistic value
  // shows at once. Then the list query is refetched with the new status.
  const listRequests = () => requests.filter((request) => request.variables?.limit === 3).length;
  const listedBefore = listRequests();
  const release = holdResponses();
  container.querySelector<HTMLInputElement>('ul input[type=checkbox]')!.click();
  await until(() => container.innerHTML.includes('<s>Write the compiler</s>'), 'the optimistic toggle');
  snapshots.optimistic = container.innerHTML;
  await until(() => heldResponses() === 1, 'the held mutation');
  snapshots.heldWhileShown = String(heldResponses());
  release();
  await until(() => listRequests() > listedBefore && heldResponses() === 0, 'the refetched list');
  await until(() => container.innerHTML.includes('<s>Write the compiler</s>'), 'the toggled todo');
  snapshots.toggled = container.innerHTML;

  // Hover a todo: its details are preloaded. A click then shows them without a fallback,
  // and without asking again.
  const detailsRequests = () => requests.filter((request) => request.variables?.id === 't3').length;
  const third = container.querySelectorAll('section ul > li')[2]!;
  third.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
  await until(() => detailsRequests() === 1, 'the preload');
  await new Promise((resolve) => setTimeout(resolve, 50));
  let detailsFallback = false;
  third.querySelector('button')!.click();
  await until(() => {
    detailsFallback ||= text().includes('Loading details…');
    return !!container.querySelector('aside');
  }, 'the details');
  snapshots.details = container.querySelector('aside')!.innerHTML;
  snapshots.detailsFallback = String(detailsFallback);
  snapshots.detailsRequests = String(detailsRequests());

  // The author's todos belong to the author: their first page came with the details, so
  // first paint sent nothing more. "More" asks for the next page, once.
  const authorPages = () => requests.filter((request) => request.variables?.id === 'u1');
  snapshots.authorPagesAtFirstPaint = String(authorPages().length);
  container.querySelector<HTMLButtonElement>('aside > button')!.click();
  await until(() => container.querySelector('aside ol')!.textContent!.includes('Take a nap'), 'the author\'s next page');
  snapshots.authorMore = container.querySelector('aside ol')!.innerHTML;
  snapshots.authorPages = JSON.stringify(authorPages().map((request) => request.variables));

  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === label) as HTMLButtonElement | undefined;
  // The paginated list is the last section; the first is the todo list.
  const allTodos = () => [...container.querySelectorAll('section')].at(-1)!;
  const listed = () => allTodos().querySelectorAll('li').length;
  let fallback = false;
  const watching = (condition: () => boolean) => () => {
    fallback ||= text().includes('Loading…');
    return condition();
  };

  // Hover "Show all todos": the feed's first page is preloaded. The click then shows it
  // without a fallback, and without asking again.
  // The feed's operation has one variable, the cursor: `{ after: null }` is its first page.
  const firstPages = () => requests.filter((request) => JSON.stringify(request.variables) === '{"after":null}').length;
  const firstPagesBefore = firstPages();
  button('Show all todos')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
  await until(() => firstPages() === firstPagesBefore + 1, 'the preloaded first page');
  await new Promise((resolve) => setTimeout(resolve, 50));
  button('Show all todos')!.click();
  await until(watching(() => listed() === 2), 'the first page');
  snapshots.allFallback = String(fallback);
  snapshots.allFirstPages = String(firstPages() - firstPagesBefore);

  // Load the next page of every todo: the first stays on screen, no fallback.
  button('Load more')!.click();
  await until(watching(() => listed() === 4), 'the second page');
  snapshots.paged = allTodos().innerHTML;

  // Another client renames a todo: a refetch shows it, keeping the list on screen meanwhile.
  renameTodo('t2', 'Wire up urql, twice');
  button('Refresh')!.click();
  await until(watching(() => container.querySelector('section')!.textContent!.includes('Wire up urql, twice')), 'the refetched list');
  snapshots.refreshed = container.innerHTML;
  snapshots.fallback = String(fallback);

  // Add a todo while the server's answer is held back: it shows on top of the list at
  // once. Then the mutation's result is read, the list is refetched with the server's
  // todo, and the subscription hears of it.
  const list = () => container.querySelector('section')!;
  const form = container.querySelector('form')!;
  form.querySelector('input')!.value = '  Try mutations  ';
  const holdAdd = holdResponses();
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await until(() => list().querySelector('ul > li')!.textContent!.includes('Try mutations'), 'the inserted todo');
  snapshots.inserted = list().innerHTML;
  holdAdd();
  await until(() => text().includes('Added “Try mutations” for Ada'), 'the mutation result');
  await until(() => text().includes('1 added, latest:'), 'the subscription event');
  // The search query lists Todo among its typenames, so adding one refetched it.
  await until(() => text().includes('Todo: Try mutations'), 'the search to refetch');
  await until(() => heldResponses() === 0 && list().textContent!.includes('3 todos'), 'the refetched list');
  snapshots.added = container.innerHTML;
  snapshots.searchRequests = String(searchedTry());

  // Delete it while the server's answer is held back: it leaves the list at once, and the
  // list is refetched without it when the server answers.
  const holdDelete = holdResponses();
  [...list().querySelectorAll('button')].find((candidate) => candidate.textContent === 'Delete')!.click();
  await until(() => !list().querySelector('ul')!.textContent!.includes('Try mutations'), 'the removed todo');
  snapshots.removed = list().querySelector('ul')!.innerHTML;
  const listedBeforeDelete = listRequests();
  holdDelete();
  await until(() => heldResponses() === 0 && listRequests() > listedBeforeDelete, 'the refetched list');
  await new Promise((resolve) => setTimeout(resolve, 50));
  snapshots.deleted = list().innerHTML;
  snapshots.deletedItems = list().querySelector('ul')!.innerHTML;

  root.unmount();
  return snapshots;
}
