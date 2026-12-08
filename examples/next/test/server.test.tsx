/**
 * A server component that awaits `getApi().fetch(definition, arg)`: getApi() hands out
 * connect(mockClient(fixture)), and the component is awaited and rendered.
 */
import { renderToString } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import SearchPage from '../src/app/search/page';
import { connect } from '../src/graphql';
import { mockClient } from '../src/graphql.testing';

let api = connect(mockClient({}));
vi.mock('../src/api', () => ({ getApi: () => api }));

const texts: string[] = [];
beforeEach(() => {
  texts.length = 0;
  api = connect(mockClient({
    query: {
      search: ({ text }) => {
        texts.push(text);
        return [{ __typename: 'Todo', id: 't1', text: 'Write tests', status: 'OPEN' }, { __typename: 'User', id: 'u1', name: 'Ada' }];
      },
      todos: [{ id: 't1', text: 'Write tests', status: 'OPEN' }, { id: 't2', text: 'Ship', status: 'DONE' }],
    },
  }));
});

it('renders what the definitions fetch, with the arguments the page passes', async () => {
  const html = renderToString(await SearchPage({ searchParams: Promise.resolve({ q: 'wr' }) }));
  expect(html).toContain('<p id="count">2<!-- --> of <!-- -->2</p>');
  expect(html).toContain('Write tests');
  expect(texts).toEqual(['wr']);
});

it('fails as the server would when a field fails', async () => {
  api = connect(mockClient({ query: { search: () => { throw new Error('search is down'); }, todos: [] } }));
  await expect(SearchPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('search is down');
});
