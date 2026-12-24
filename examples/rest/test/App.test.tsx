/**
 * The app on its own client and resolvers, with the REST handler in place of the network.
 * `calls` is what reached the API: the fields on screen decide it, and nothing else is asked.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { createRest } from '../server/rest';
import { App } from '../src/App';
import { Root } from '../src/Root';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

/** The app on a REST API of its own, which answers 503 while `down` is set. */
async function open() {
  const rest = createRest();
  const api = { calls: [] as string[], down: false };
  const fetch: typeof globalThis.fetch = async (path, init) => {
    api.calls.push(`${init?.method ?? 'GET'} ${path}`);
    return api.down ? new Response('', { status: 503 }) : rest(new Request(new URL(String(path), 'http://localhost'), init));
  };
  const container = document.createElement('div');
  document.body.append(container);
  const render = () => act(async () => createRoot(container).render(<Root fetch={fetch}><App /></Root>));
  const text = () => container.textContent ?? '';
  const click = (label: string) =>
    act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === label)!.click());
  return { api, container, render, text, click };
}

it('calls the endpoints the fields on screen need: a list of titles asks for no author', async () => {
  const { api, render, text, click } = await open();
  await render();
  await until(() => text().includes('The first bug'));
  expect(api.calls).toEqual(['GET /api/posts?limit=10']);

  api.calls.length = 0;
  await click('The first bug');
  await until(() => text().includes('Keep the moth.'));
  expect(text()).toContain('By Grace');
  expect(api.calls.sort()).toEqual(['GET /api/posts/3', 'GET /api/posts/3/comments', 'GET /api/users/grace']);
});

it('renames with a PATCH, and both queries that show the title ask their endpoints again', async () => {
  const { api, container, render, text, click } = await open();
  await render();
  await until(() => text().includes('The first bug'));
  await click('The first bug');
  await until(() => text().includes('Keep the moth.'));

  api.calls.length = 0;
  container.querySelector('input')!.value = 'The first moth';
  await click('Rename');
  await until(() => text().split('The first moth').length === 3 && !text().includes('The first bug'));
  expect(text().split('The first moth')).toHaveLength(3); // the row and the heading
  expect(api.calls[0]).toBe('PATCH /api/posts/3');
  expect(api.calls.slice(1).sort()).toEqual(['GET /api/posts/3', 'GET /api/posts/3/comments', 'GET /api/posts?limit=10', 'GET /api/users/grace']);
});

it('shows a failed call with the endpoint it names, and Retry asks again', async () => {
  const { api, render, text, click } = await open();
  api.down = true;
  await render();
  await until(() => text().includes('Could not load'));
  expect(text()).toContain('GET /posts?limit=10 answered 503');

  api.down = false;
  await click('Retry');
  await until(() => text().includes('The first bug'));
  expect(text()).not.toContain('Could not load');
});
