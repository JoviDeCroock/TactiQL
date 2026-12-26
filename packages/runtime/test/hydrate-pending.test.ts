/**
 * A value pending in the tab while React hydrates the server's HTML: a mutation called before the hydration rendered
 * (code outside React: an offline queue replayed, a socket handler). The hydrating render shows what the server
 * rendered, so React keeps its HTML; the optimistic value shows in the render right after that commit. Its development
 * check of what is on screen waits for the views the hydration mounts.
 *
 * React only: Preact's hydration does not compare the first render with the HTML, and tells no hydrating render apart.
 */
import { Window } from 'happy-dom';
import { Client, cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../src/client.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';
import { createServer, gate, until } from './scenarios.ts';
import { rename, texts, todos } from './session.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const { renderToString } = await import('react-dom/server');
const { startPages, startQuery, Provider } = await import('../src/react.ts');

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

/** `startPages()` of two todos a page by offset. */
const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'PendingFeedQuery',
  id: 'pending-feed',
  document:
    'query PendingFeedQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** A browser client restoring what a server's client fetched (urql's `ssrExchange`), and its request log. */
async function restored(fetched: (client: Client) => Promise<unknown>) {
  const server = createServer();
  const make = (ssr: ReturnType<typeof ssrExchange>) =>
    new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, ssr, fetchExchange],
      fetch: server.fetch,
      preferGetMethod: false,
    });
  const rendering = ssrExchange({ isClient: false });
  await fetched(make(rendering));
  const client = make(ssrExchange({ isClient: true, initialState: rendering.extractData() }));
  return { server, client, log: requestLog(client) };
}

/** The lists' two ways to read: a query, and a feed's page one. */
const readers = {
  query: (made: Client) => connect(made).fetch(todos, 2),
  feed: (made: Client) => made.query(toDocument(feedQuery), { offset: 0, limit: 2 }).toPromise(),
};
const read = (kind: keyof typeof readers) =>
  kind === 'query'
    ? texts(startQuery(todos, 2))!
    : (startPages as unknown as (...args: unknown[]) => { pages: { text: string }[][] })(
        feedQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query: unknown) => (query as { todoList: { text: string }[] }).todoList,
        (page: unknown[], offset = 0) => (page.length === 2 ? (offset as number) + 2 : null),
      )
        .pages.flat()
        .map((row) => row.text)
        .join(' ');

describe.each(['query', 'feed'] as const)('a mutation called before the hydration rendered (React, a %s)', (kind) => {
  it('the hydrating render shows the HTML, the optimistic value the render after it, and nothing warns', async () => {
    const { server, client, log } = await restored(readers[kind]);
    // The mutation's answer waits: its optimistic value is what the tab has meanwhile.
    const answer = gate();
    server.hold = (_request, variables) => ('text' in variables ? answer.promise : undefined);
    clear.push(() => answer.release());
    const renders: string[] = [];
    function List() {
      const text = read(kind);
      renders.push(text);
      return react.createElement('p', null, text);
    }
    const tree = react.createElement(
      Provider,
      { value: client },
      react.createElement(react.Suspense, { fallback: 'Loading' }, react.createElement(List)),
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(
      react.createElement(react.Suspense, { fallback: 'Loading' }, react.createElement('p', null, 't1 t2')),
    );
    document.body.appendChild(container);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    clear.push(
      () => warn.mockRestore(),
      () => container.remove(),
    );
    const errors: unknown[] = [];
    const root = reactDOM.hydrateRoot(container as unknown as Element, tree, {
      onRecoverableError: (error) => void errors.push(error),
    });
    clear.push(() => root.unmount());
    // The same task: React has rendered nothing yet.
    const done = connect(client).mutation(
      rename,
      'renameTodo',
      { id: 't1', text: 'renamed' },
      { optimistic: { id: 't1', text: 'optimistic' }, refetch: false },
    );
    await until(() => expect(container.textContent).toBe('optimistic t2'));
    expect(renders[0]).toBe('t1 t2');
    answer.release();
    await done;
    await until(() => expect(container.textContent).toBe('renamed t2'));
    expect(errors).toEqual([]);
    expect(warn.mock.calls.flat().join('\n')).toBe('');
    // The mutation alone: its result carries what it wrote, and the restored list is not asked again.
    expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual(['mutation renameTodo (call)']);
  });
});
