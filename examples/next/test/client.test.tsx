// @vitest-environment happy-dom
/**
 * Client components on a mockClient(): a feed (Feed) answered by field names, and a list prop that
 * takes a pasted list fixture in either spelling. `screen.test.tsx` has the feed's pages, a mutation
 * with an optimistic value, and what each click sends.
 */
import { Provider } from '@tactiql/runtime/react';
import { mock, networkError } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { prerender } from 'react-dom/static';
import { expect, it } from 'vitest';
import { Feed } from '../src/app/Feed';
import { Results } from '../src/app/search/Results';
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
