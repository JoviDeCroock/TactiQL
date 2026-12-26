/**
 * A page a server rendered with a `QueryBoundary` in each row of a list, hydrated: the list renders once, and each row
 * keeps the server's HTML. Reading that a render hydrates had React render the list again right after it, an update to
 * every boundary below it not hydrated yet: React 18 then renders those from nothing (its error #421), and React 19
 * rendered the list again for each of them.
 */
import { Window } from 'happy-dom';
import { Client, cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';
import { connect } from '../src/signals.ts';
import { createServer, quiet, until } from './scenarios.ts';
import { texts, todos } from './session.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const { createElement } = await import('react');
const { hydrateRoot } = await import('react-dom/client');
const { renderToString } = await import('react-dom/server');
const { startQuery, Provider, QueryBoundary } = await import('../src/react.ts');

/** Requests of their own: the list's and each row's. */
const [LIST, ...ROWS] = [2, 3, 4, 5];

it('hydrates a list once, and the boundary in each row from the HTML the server sent', async () => {
  const server = createServer();
  let requests = 0;
  const client = (ssr: ReturnType<typeof ssrExchange>) =>
    new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, ssr, fetchExchange],
      fetch: (...sent) => (requests++, server.fetch(...sent)),
      preferGetMethod: false,
    });
  const rendering = ssrExchange({ isClient: false });
  const api = connect(client(rendering));
  await Promise.all([LIST!, ...ROWS].map((limit) => api.fetch(todos, limit)));
  const data = rendering.extractData();

  let lists = 0;
  function Row({ limit }: { limit: number }) {
    return createElement('b', null, texts(startQuery(todos, limit)));
  }
  function List() {
    lists++;
    const shown = texts(startQuery(todos, LIST!));
    const rows = ROWS.map((limit) =>
      createElement(QueryBoundary, { key: limit, pending: '…', fallback: 'failed' }, createElement(Row, { limit })),
    );
    return createElement('div', null, shown, rows);
  }
  const page = (): ReactNode =>
    createElement(
      Provider,
      { value: client(ssrExchange({ isClient: true, initialState: data })) },
      createElement(QueryBoundary, { pending: '…', fallback: 'failed' }, createElement(List)),
    );

  const container = document.createElement('div');
  container.innerHTML = renderToString(page());
  document.body.appendChild(container);
  const html = container.innerHTML;
  const sent = [...container.querySelectorAll('b')];
  expect(sent).toHaveLength(ROWS.length);
  [lists, requests] = [0, 0];

  const errors: unknown[] = [];
  const root = hydrateRoot(container, page(), { onRecoverableError: (error) => void errors.push(error) });
  await until(() => expect(lists).toBeGreaterThan(0));
  await quiet();
  expect(lists).toBe(1);
  expect(requests).toBe(0);
  expect(errors).toEqual([]);
  expect([...container.querySelectorAll('b')].every((row, index) => row === sent[index])).toBe(true);
  expect(container.innerHTML).toBe(html);
  root.unmount();
  container.remove();
});
