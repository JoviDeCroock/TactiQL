// @vitest-environment happy-dom
/**
 * Client components on a mockClient(): a definition run with startQuery() and a mutation
 * with an optimistic value (LiveStatus), a feed (Feed), answered by field names. A list prop
 * takes a pasted list fixture in either spelling. requestLog(client) on a mockClient: what a
 * click sends, and why.
 */
import { Provider } from '@tactiql/runtime/react';
import { mock, networkError, requestLog } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { prerender } from 'react-dom/static';
import { expect, it } from 'vitest';
import { Feed } from '../src/app/Feed';
import { Results } from '../src/app/search/Results';
import { LiveStatus } from '../src/app/todos/[id]/LiveStatus';
import type { SearchResult } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(element: React.ReactNode) {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(element));
  for (let i = 0; i < 50 && !container.textContent; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  return container;
}

it('runs a definition and a mutation on the fixture, the optimistic value first', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const todo = { id: 't1', text: 'Write tests', status: 'OPEN' as 'OPEN' | 'DONE', author: { avatar: 'avatar', id: 'u1', name: 'Ada' } };
  const client = mockClient({
    query: { todo: ({ id }) => ({ ...todo, id }) },
    mutation: {
      toggleTodo: async ({ id }) => {
        await held;
        todo.status = 'DONE';
        return { ...todo, id };
      },
    },
  });
  const container = await mount(<Provider value={client}><Suspense fallback="loading"><LiveStatus id="t1" /></Suspense></Provider>);
  expect(container.querySelector('#status')!.textContent).toBe('OPEN');
  await act(async () => (container.querySelector('#toggle') as HTMLButtonElement).click());
  expect(container.querySelector('#status')!.textContent).toBe('DONE');
  await act(async () => release());
  expect(container.querySelector('#status')!.textContent).toBe('DONE');
});

it('logs what a click sends, and why, on the mock client', async () => {
  const todo = { id: 't1', text: 'Write tests', status: 'OPEN' as 'OPEN' | 'DONE', author: { avatar: 'avatar', id: 'u1', name: 'Ada' } };
  const client = mockClient({
    query: { todo: ({ id }) => ({ ...todo, id }) },
    mutation: { toggleTodo: ({ id }) => ({ ...todo, id, status: (todo.status = todo.status === 'OPEN' ? 'DONE' : 'OPEN') }) },
  });
  const log = requestLog(client);
  const container = await mount(<Provider value={client}><Suspense fallback="loading"><LiveStatus id="t1" /></Suspense></Provider>);
  // What reached the mock client: an entry is an operation started (a suspended render starts it again), not a request.
  const sent = () => log.sent;
  expect(sent()).toEqual(['query queries_todoByIdQuery (mount)']);
  log.clear();
  await act(async () => (container.querySelector('#toggle') as HTMLButtonElement).click());
  const mutation = () => log.find((entry) => entry.kind === 'mutation');
  for (let i = 0; i < 50 && !mutation()?.skipped; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  for (let i = 0; i < 50 && sent().length < 2; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  // The mutation selects what its call names, the id and the status. The query reads more of the
  // todo than that, so it is asked again, once, and says which call made it.
  expect(sent()).toEqual(['mutation toggleTodo (call)', `query queries_todoByIdQuery (mutation: toggleTodo) after ${mutation()!.id}`]);
  expect(mutation()).toMatchObject({
    operation: 'toggleTodo',
    variables: { id: 't1' },
    reason: 'call',
    outcome: 'network',
  });
  expect(container.querySelector('#status')!.textContent).toBe('DONE');
  log.stop();
});

it('loads a feed\'s pages from one field function', async () => {
  const texts = ['one', 'two', 'three'];
  const client = mockClient({
    query: {
      todoPages: ({ first, after }) => {
        const start = after ? Number(after) : 0;
        const edges = texts.slice(start, start + first).map((text, index) => ({ cursor: String(start + index + 1), node: { id: String(start + index + 1), text } }));
        return { edges, pageInfo: { hasNextPage: start + first < texts.length, endCursor: edges.at(-1)?.cursor ?? null } };
      },
    },
  });
  const container = await mount(<Provider value={client}><Suspense fallback="loading"><Feed /></Suspense></Provider>);
  expect(container.querySelector('#feed')!.textContent).toBe('onetwo');
  await act(async () => (container.querySelector('#more') as HTMLButtonElement).click());
  for (let i = 0; i < 50 && container.querySelector('#feed')!.textContent !== 'onetwothree'; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(container.querySelector('#feed')!.textContent).toBe('onetwothree');
});

it('shows a page that failed with a retry, which asks for that page again', async () => {
  let failing = true;
  const client = mockClient({
    query: {
      todoPages: ({ after }) => {
        if (after && failing) throw networkError('offline');
        const edges = after ? [{ cursor: '3', node: { id: '3', text: 'three' } }] : [{ cursor: '1', node: { id: '1', text: 'one' } }, { cursor: '2', node: { id: '2', text: 'two' } }];
        return { edges, pageInfo: { hasNextPage: !after, endCursor: edges.at(-1)!.cursor } };
      },
    },
  });
  const container = await mount(<Provider value={client}><Suspense fallback="loading"><Feed /></Suspense></Provider>);
  const more = () => container.querySelector('#more') as HTMLButtonElement;
  await act(async () => more().click());
  for (let i = 0; i < 50 && !container.querySelector('[role=alert]'); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  // The pages stay; the error and a retry show.
  expect(container.querySelector('#feed')!.textContent).toBe('onetwo');
  expect(container.querySelector('[role=alert]')!.textContent).toContain('offline');
  expect(more().textContent).toBe('Retry');
  failing = false;
  await act(async () => more().click());
  for (let i = 0; i < 50 && container.querySelector('#feed')!.textContent !== 'onetwothree'; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(container.querySelector('#feed')!.textContent).toBe('onetwothree');
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it('says what to render a feed in when no Provider gives a client', async () => {
  await expect(prerender(<Feed />, { onError: () => {} })).rejects.toThrow(/^tactiql: startPages\(\) needs a urql client.*<Provider value=\{mockClient\(/);
});

it('renders a list prop from a pasted list fixture, in either spelling', async () => {
  const one = [mock<SearchResult>({ __typename: 'Todo', id: 't1', text: 'Write tests', status: 'OPEN' })];
  const other = mock<SearchResult[]>([{ __typename: 'User', id: 'u1', name: 'Ada' }]);
  expect((await mount(<Results results={one} />)).textContent).toBe('Write tests (OPEN)');
  expect((await mount(<Results results={other} />)).textContent).toBe('Ada');
});
