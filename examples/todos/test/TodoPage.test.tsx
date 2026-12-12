/**
 * A part that may come later (what @defer does elsewhere): the comments are a component with a
 * query of its own under <Suspense>, preloaded together with the header's. Both requests go out
 * before either answers; the header shows while the comments are still on their way.
 */
import { Provider } from '@tactiql/runtime/react';
import { lineOf, requestLog } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { connect } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';
import { preloadTodoPage } from '../src/pageQueries';
import { TodoPage } from '../src/TodoPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('sends both requests together and shows the header before the slow part', async () => {
  let answer = () => {};
  const slow = new Promise<void>((resolve) => (answer = resolve));
  const client = mockClient({
    query: {
      todo: ({ id }) => ({
        id, text: 'Write the compiler', status: 'OPEN',
        author: { id: 'u1', name: 'Ada', todoPages: { edges: [], pageInfo: { endCursor: null, hasNextPage: false } } },
        // The details read five comments; the slow part asks for twenty: in flight until the test answers.
        comments: ({ first }) => (first === 20 ? slow.then(() => [{ id: 'c1', body: 'Ship it' }]) : []),
      }),
    },
  });
  const log = requestLog(client);
  preloadTodoPage(connect(client), 't1');
  // Both went out before either answered (each preload looks in the cache first: `cache` entries, no request).
  const requests = () => log.filter((entry) => entry.outcome !== 'cache');
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query details_todoDetailsQuery (call: preload)', undefined],
    ['query pageQueries_todoCommentsQuery (call: preload)', undefined],
  ]);

  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Provider value={client}><Suspense fallback="loading"><TodoPage id="t1" /></Suspense></Provider>));
  expect(container.textContent).toBe('Write the compilerLoading comments…');
  await act(async () => answer());
  expect(container.textContent).toBe('Write the compilerShip it');
  // The render asked for nothing more: the two preloads answered it.
  expect(requests().map((entry) => [lineOf(entry), entry.outcome])).toEqual([
    ['query details_todoDetailsQuery (call: preload)', 'network'],
    ['query pageQueries_todoCommentsQuery (call: preload)', 'network'],
  ]);
  await act(async () => root.unmount());
});
