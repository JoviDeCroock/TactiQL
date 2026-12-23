/**
 * What `tactiql print --fixture AllTodos` prints, pasted unchanged between the two markers
 * (packages/cli's examples test checks it is what the command prints now), rendered as its
 * first line says: the screen shows the fixture's rows, and "Load more" loads the page after them, which ends the feed.
 */
import { Provider } from '@tactiql/runtime/react';
import { requestLog } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { AllTodos } from '../src/AllTodos';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(done()).toBe(true);
}

// $ tactiql print --fixture AllTodos
// AllTodos in src/AllTodos.tsx starts AllTodos_deleteTodoMutation, AllTodos_onSubmit_addTodoMutation, TodoItem_toggleTodoMutation, feeds_allTodosPagesQuery, useViewerQuery: <Provider value={mockClient(fixture)}><AllTodos /></Provider>, or connect(mockClient(fixture)) where it gets its api
// import { mockClient, type ClientFixture } from './graphql.testing';
const fixture = {
  query: {
    todoPages: ({ after }) => (after != null ? { edges: [], pageInfo: { endCursor: null, hasNextPage: false } } : {
      edges: [{
        cursor: 'cursor',
        node: {
          id: '3',
          author: { id: '3', avatar: 'avatar', name: 'name' },
          status: 'OPEN',
          text: 'text',
        },
      }],
      pageInfo: { endCursor: 'endCursor', hasNextPage: true },
    }),
    viewer: { avatar: 'avatar', id: '4', name: 'name' },
  },
  mutation: {
    deleteTodo: false,
    // one answer for every text; per value: addTodo: ({ text }) => (text === 'text' ? { ... } : { ... })
    addTodo: ({ text }) => ({ author: { id: '1' }, id: '1', status: 'OPEN', text }),
    // one answer for every id; per value: toggleTodo: ({ id }) => (id === '2' ? { ... } : { ... })
    toggleTodo: ({ id }) => ({ author: { id: '2' }, id, status: 'OPEN', text: 'text' }),
  },
} satisfies ClientFixture;
// (end of what it prints)

it('shows the printed fixture\'s rows, and "Load more" ends', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const client = mockClient(fixture);
  const log = requestLog(client);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><AllTodos /></Suspense></Provider>));
  await until(() => container.querySelectorAll('li').length > 0);
  // Page one has the rows, on the one page request mounting sends (beside the viewer's query).
  const pages = () => log.sent.filter((line) => line.startsWith('page '));
  expect(pages(), log.lines.join('\n')).toEqual(['page feeds_allTodosPagesQuery (mount)']);
  const more = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Load more');
  // The first page says a next one exists; the next has no rows and ends the feed.
  expect(more()).toBeDefined();
  await act(async () => more()!.click());
  await until(() => !more());
  expect(pages(), log.lines.join('\n')).toHaveLength(2);
  expect(container.querySelectorAll('li').length).toBeGreaterThan(0);
  log.stop();
  await act(async () => root.unmount());
});
