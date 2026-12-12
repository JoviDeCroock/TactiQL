// @vitest-environment happy-dom
/**
 * One screen with a feed paged by a click (Feed), a live query and a mutation with an
 * optimistic value (LiveStatus), on one mockClient(): the fixture is the two that `tactiql
 * print --fixture Feed` and `--fixture LiveStatus` print, with functions where an answer
 * depends on the arguments (the next page, the todo toggled). requestLog(client) says what
 * each click sent, and why.
 */
import { Provider } from '@tactiql/runtime/react';
import { lineOf, requestLog, type RequestEntry } from '@tactiql/runtime/testing';
import { act, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { cacheExchange, mapExchange } from 'urql';
import { expect, it } from 'vitest';
import { Feed } from '../src/app/Feed';
import { LiveStatus } from '../src/app/todos/[id]/LiveStatus';
import { mockClient, type ClientFixture } from '../src/graphql.testing';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Screen() {
  return (
    <main>
      <Suspense fallback="loading feed"><Feed /></Suspense>
      <Suspense fallback="loading todo"><LiveStatus id="t1" /></Suspense>
    </main>
  );
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));

it('pages a feed, runs a mutation shown at once, and follows a live query, each click sending what it should', async () => {
  const texts = ['one', 'two', 'three'];
  const status = { t1: 'OPEN' as 'OPEN' | 'DONE' };
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const fixture = {
    query: {
      // Each page from the arguments the feed sends: `after` is the cursor of the last item.
      todoPages: ({ first, after }) => {
        const start = after ? Number(after) : 0;
        const edges = texts.slice(start, start + first).map((text, index) => ({ cursor: String(start + index + 1), node: { id: `f${start + index + 1}`, text } }));
        return { edges, pageInfo: { hasNextPage: start + first < texts.length, endCursor: edges.at(-1)?.cursor ?? null } };
      },
      todo: ({ id }) => ({ id, status: status.t1, text: 'Write tests', author: { avatar: 'avatar', id: 'u1', name: 'Ada' } }),
    },
    mutation: {
      // The answer depends on the arguments, and waits until the test lets it go.
      toggleTodo: async ({ id }) => {
        await held;
        status.t1 = status.t1 === 'OPEN' ? 'DONE' : 'OPEN';
        return { id, status: status.t1, text: 'Write tests', author: { id: 'u1' } };
      },
    },
  } satisfies ClientFixture;
  const client = mockClient(fixture);
  const log = requestLog(client);
  // What reached the mock client: an entry is an operation started (a suspended render starts it again), not a request.
  const network = () => log.filter((entry) => entry.outcome === 'network');
  const sent = () => network().map(lineOf);
  const what = (entry: RequestEntry) => [entry.kind, entry.operation, entry.reason, entry.variables];
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 100 && !done(); i++) await settle();
  };

  const container = document.createElement('div');
  await act(async () => createRoot(container).render(<Provider value={client}><Screen /></Provider>));
  const text = (selector: string) => container.querySelector(selector)?.textContent;
  await until(() => text('#feed') === 'onetwo' && text('#status') === 'OPEN');
  expect([text('#feed'), text('#status')]).toEqual(['onetwo', 'OPEN']);
  expect(sent().sort()).toEqual(['page queries_inboxPagesQuery (mount)', 'query queries_todoByIdQuery (mount)']);
  log.clear();

  await act(async () => (container.querySelector('#more') as HTMLButtonElement).click());
  await until(() => text('#feed') === 'onetwothree');
  expect(text('#feed')).toBe('onetwothree');
  expect(container.querySelector('#more')).toBeNull();
  // One page, from the cursor of the last item.
  expect(network().map(what)).toEqual([['page', 'queries_inboxPagesQuery', 'page', { after: '2' }]]);
  log.clear();

  await act(async () => (container.querySelector('#toggle') as HTMLButtonElement).click());
  // The optimistic value first, while the server holds the answer.
  expect(text('#status')).toBe('DONE');
  await act(async () => release());
  await until(() => sent().length >= 3);
  expect(text('#status')).toBe('DONE');
  // The mutation, then what the document cache asks again because a Todo changed: each page
  // of the feed, from its first (a list of Todo). The live query holds the todo with every
  // field the result carries, so the result patches it and it is not asked again.
  const [mutation, ...refetched] = network();
  expect(what(mutation!)).toEqual(['mutation', 'toggleTodo', 'call', { id: 't1' }]);
  expect(refetched.map(what).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
    ['page', 'queries_inboxPagesQuery', 'mutation', { after: '2' }],
    ['page', 'queries_inboxPagesQuery', 'mutation', { after: null }],
  ]);
  for (const entry of refetched) expect(entry.after).toBe(mutation!.id);
  expect(mutation!.skipped).toEqual([{ operation: 'queries_todoByIdQuery', variables: { id: 't1' }, rule: 'patched' }]);
  log.stop();
});

it("logs a feed's page answered with neither data nor errors as failed, as the feed takes it", async () => {
  const texts = ['one', 'two', 'three'];
  const fixture = {
    query: {
      todoPages: ({ first, after }) => {
        const start = after ? Number(after) : 0;
        const edges = texts.slice(start, start + first).map((text, index) => ({ cursor: String(start + index + 1), node: { id: `f${start + index + 1}`, text } }));
        return { edges, pageInfo: { hasNextPage: start + first < texts.length, endCursor: edges.at(-1)?.cursor ?? null } };
      },
    },
  } satisfies ClientFixture;
  // A server that answers the second page with `{ "data": null }`.
  const empty = mapExchange({ onResult: (result) => (result.operation.variables?.after === '2' ? { ...result, data: null } : result) });
  const client = mockClient(fixture, { exchanges: [cacheExchange, empty] });
  const log = requestLog(client);
  const container = document.createElement('div');
  await act(async () => createRoot(container).render(<Provider value={client}><Suspense fallback="loading feed"><Feed /></Suspense></Provider>));
  const text = (selector: string) => container.querySelector(selector)?.textContent;
  for (let i = 0; i < 100 && text('#feed') !== 'onetwo'; i++) await settle();
  log.clear();
  await act(async () => (container.querySelector('#more') as HTMLButtonElement).click());
  for (let i = 0; i < 100 && !log.some((entry) => entry.outcome); i++) await settle();
  expect(log.map((entry) => [entry.kind, entry.variables, entry.outcome])).toEqual([['page', { after: '2' }, 'failed']]);
  // The feed keeps its pages and offers the page again.
  expect(text('#feed')).toBe('onetwo');
  expect(container.querySelector('#more')).not.toBeNull();
  log.stop();
});
