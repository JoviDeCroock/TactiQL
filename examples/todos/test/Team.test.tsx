/**
 * A nullable field whose resolver fails: with `partial: true` the screen shows what loaded, the
 * failed field is null, and `errorsOf(query)` names it by its path. On the fixture client a field
 * function that throws is an error at its path, as the server's presence service is for Grace.
 */
import { Provider } from '@tactiql/runtime/react';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { mockClient } from '../src/graphql.testing';
import { Team } from '../src/Team';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ada = { id: 'u1', name: 'Ada', status: 'Writing the compiler' };
const grace = {
  id: 'u2',
  name: 'Grace',
  status: () => {
    throw new Error('The presence service is down');
  },
};

async function render(client: ReturnType<typeof mockClient>) {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><Team /></Suspense></Provider>));
  return { container, unmount: () => act(async () => root.unmount()) };
}

it('shows the authors with the status that loaded, and says which failed', async () => {
  const client = mockClient({ query: { todos: [{ id: 't1', author: ada }, { id: 't2', author: grace }, { id: 't3', author: ada }] } });
  const { container, unmount } = await render(client);
  expect(container.textContent).toBe('Ada: Writing the compilerGrace: status unknownCould not load todos.1.author.status');
  await unmount();
});

it('shows no message when every status loaded', async () => {
  const client = mockClient({ query: { todos: [{ id: 't1', author: ada }] } });
  const { container, unmount } = await render(client);
  expect(container.textContent).toBe('Ada: Writing the compiler');
  await unmount();
});
