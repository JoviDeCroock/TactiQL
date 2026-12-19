/**
 * `isRefreshing` and server rendering: false in a server render and while the client hydrates
 * the server's HTML (the first client render matches it), and true for the one refresh of the
 * restored data (urql's `ssrExchange` with `staleWhileRevalidate`, `stale: restored` in the
 * request log) until its answer is in. React and Preact components and feeds, and a React feed
 * whose page is asked again while it hydrates.
 */
import { Window } from 'happy-dom';
import { Client, cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import { connect } from '../src/signals.ts';
import { lineOf, requestLog } from '../src/testing.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';
import { gate } from './optimistic.ts';
import { createServer, until } from './scenarios.ts';
import { texts, todos } from './session.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');
const preactCompat = await import('preact/compat');
const { renderToString } = await import('react-dom/server');
const { renderToString: preactRender } = await import('preact-render-to-string');

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

/** urql keeps which keys `ssrExchange` asked again in its module: each test restores a key of its own. */
let nextLimit = 2;

/** `startPages()` of two todos a page by offset. */
const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'RestoredFeedQuery',
  id: 'restored-feed',
  document: 'query RestoredFeedQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/**
 * A browser client restoring what a server rendered (`fetched` with the server's client), its
 * request log, and a gate that holds the refresh's answer.
 */
async function restored(fetched: (client: Client) => Promise<unknown>) {
  const server = createServer();
  const make = (ssr: ReturnType<typeof ssrExchange>) =>
    new Client({ url: 'http://localhost/graphql', exchanges: [cacheExchange, ssr, fetchExchange], fetch: server.fetch, preferGetMethod: false });
  const rendering = ssrExchange({ isClient: false });
  await fetched(make(rendering));
  const client = make(ssrExchange({ isClient: true, initialState: rendering.extractData(), staleWhileRevalidate: true }));
  const held = gate();
  server.hold = () => held.promise;
  return { server, client, log: requestLog(client), held };
}

type Framework = 'react' | 'preact';

/** The server's HTML of a paragraph in a Suspense boundary, as React or Preact renders it. */
const serverHTML = (framework: Framework, text: string) =>
  framework === 'react'
    ? renderToString(react.createElement(react.Suspense, { fallback: 'Loading' }, react.createElement('p', null, text)))
    : preactRender(preact.h(preactCompat.Suspense as never, { fallback: 'Loading' }, preact.h('p', null, text)));

/** Hydrates the server's HTML of `text` with `tree` in a fresh container; React's recoverable errors (a mismatch) are kept. */
function hydrate(framework: Framework, text: string, tree: unknown) {
  const container = document.createElement('div');
  container.innerHTML = serverHTML(framework, text);
  document.body.appendChild(container);
  const errors: unknown[] = [];
  if (framework === 'react') {
    const root = reactDOM.hydrateRoot(container as unknown as Element, tree as never, { onRecoverableError: (error) => void errors.push(error) });
    clear.push(() => root.unmount());
  } else {
    preact.hydrate(tree as never, container as never);
    clear.push(() => preact.render(null, container as never));
  }
  clear.push(() => container.remove());
  return { container, errors };
}

// React and Preact throughout this file: hydration, and how a server render is told apart, are each binding's own.
describe.each(['react', 'preact'] as const)('isRefreshing over restored data (%s)', (framework) => {
  const bindings = () => (framework === 'react' ? import('../src/react.ts') : import('../src/preact.ts'));
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;

  it('is false while hydrating (the first render matches the HTML), and true for the refresh of the restored data until its answer', async () => {
    const limit = nextLimit++;
    const { server, client, log, held } = await restored((made) => connect(made).fetch(todos, limit));
    const shownText = server.todos.slice(0, limit).map((todo) => todo.text).join(' ');
    const { startQuery, isRefreshing, Provider } = await bindings();
    const renders: string[] = [];
    function List() {
      const data = startQuery(todos, limit);
      const text = `${texts(data)}${isRefreshing(data) ? ' [refreshing]' : ''}`;
      renders.push(text);
      return jsx('p', null, text);
    }
    const { container, errors } = hydrate(framework, shownText, jsx(Provider, { value: client }, jsx(Suspense, { fallback: 'Loading' }, jsx(List, null))));
    await until(() => expect(renders[0]).toBe(shownText));
    await until(() => expect(container.textContent).toBe(`${shownText} [refreshing]`));
    held.release();
    await until(() => expect(container.textContent).toBe(shownText));
    expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([expect.stringMatching(/^query session_todosQuery \(stale: restored\)/)]);
    expect(errors).toEqual([]);
  });
});

/**
 * A feed whose first page the server rendered: urql's `ssrExchange` restores it with
 * `staleWhileRevalidate` and asks the network for it again once. The hydrating render shows the
 * restored page (no fallback over data the client has), and the feed is refreshing from the next
 * render until that one request answers.
 */
describe.each(['react', 'preact'] as const)('a feed over restored data (%s)', (framework) => {
  it('shows the restored page as it hydrates, asks for it again once, and is refreshing until the answer', async () => {
    // A page size of its own: urql asks a restored key again once per module (see `nextLimit`).
    const limit = nextLimit++;
    const { server, client, log, held } = await restored((made) => made.query(toDocument(feedQuery), { offset: 0, limit }).toPromise());
    const shown = server.todos.slice(0, limit).map((todo) => todo.text).join(',');
    const { startPages, isRefreshing, Provider } = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
    const renders: string[] = [];
    function List() {
      const feed = (startPages as unknown as (...args: unknown[]) => { pages: { text: string }[][] })(feedQuery, (offset = 0) => [{ offset, limit }, offset],
        (query: unknown) => (query as { todoList: { text: string }[] }).todoList, (page: unknown[], offset = 0) => (page.length === limit ? (offset as number) + limit : null));
      const text = `list: ${feed.pages.flat().map((row) => row.text).join(',')}${isRefreshing(feed) ? ' [refreshing]' : ''};`;
      renders.push(text);
      return jsx('p', null, text);
    }
    const { container, errors } = hydrate(framework, `list: ${shown};`, jsx(Provider, { value: client }, jsx(Suspense, { fallback: 'Loading' }, jsx(List, null))));
    // The refresh is held: a render that suspended until it answers renders nothing meanwhile.
    await until(() => expect(renders[0]).toBe(`list: ${shown};`));
    await until(() => expect(container.textContent).toBe(`list: ${shown} [refreshing];`));
    expect(container.textContent).not.toContain('Loading');
    held.release();
    await until(() => expect(container.textContent).toBe(`list: ${shown};`));
    expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([expect.stringMatching(/^page RestoredFeedQuery \(stale: restored\)/)]);
    expect(errors).toEqual([]);
  });
});

/** A client with a page of todos read (a reader holds it) and a `network-only` request of it on its way, held. */
async function refreshingNow(limit: number) {
  const server = createServer();
  const client = server.client(true);
  requestLog(client);
  const document_ = toDocument(todos.artifact);
  await new Promise<void>((resolve) => {
    const reader = client.query(document_, { limit }).subscribe((result) => result.data && resolve());
    clear.push(() => reader.unsubscribe());
  });
  const held = gate();
  server.hold = () => held.promise;
  void client.query(document_, { limit }, { requestPolicy: 'network-only' }).toPromise();
  clear.push(() => held.release());
  return { server, client };
}

describe.each(['react', 'preact'] as const)('isRefreshing on the server (%s)', (framework) => {
  it('is false in a server render, though a request asking again for the data is on its way', async () => {
    const limit = nextLimit++;
    const { server, client } = await refreshingNow(limit);
    const { startQuery, isRefreshing, Provider } = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    function List() {
      const data = startQuery(todos, limit);
      return jsx('p', null, `${texts(data)}${isRefreshing(data) ? ' [refreshing]' : ''}`);
    }
    const tree = jsx(Provider, { value: client }, jsx(framework === 'react' ? react.Suspense : preactCompat.Suspense, { fallback: 'Loading' }, jsx(List, null)));
    const shownText = server.todos.slice(0, limit).map((todo) => todo.text).join(' ');
    if (framework === 'react') {
      expect(renderToString(tree)).toContain(`<p>${shownText}</p>`);
      return;
    }
    // A server has no document: Preact's server render knows it is one by that alone.
    const browser = globalThis.document;
    Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true, writable: true });
    try {
      expect(preactRender(tree)).toContain(`<p>${shownText}</p>`);
    } finally {
      Object.defineProperty(globalThis, 'document', { value: browser, configurable: true, writable: true });
    }
  });
});

/**
 * A feed's page asked again from the network while React hydrates it: another reader of the
 * page holds its result (urql hands it to the feed's first read) and a `network-only` request of
 * it is on its way. The hydrating render says no refresh, as the server's HTML does, and the
 * next render says it until the answer is in.
 */
describe('isRefreshing of a feed while hydrating (react)', () => {
  it('is false while hydrating, and true for a request of its page on its way from the next render until its answer', async () => {
    const server = createServer();
    const client = server.client(true);
    const log = requestLog(client);
    const variables = { offset: 0, limit: 2 };
    await new Promise<void>((resolve) => {
      const reader = client.query(toDocument(feedQuery), variables).subscribe((result) => result.data && resolve());
      clear.push(() => reader.unsubscribe());
    });
    const held = gate();
    server.hold = () => held.promise;
    const again = client.query(toDocument(feedQuery), variables, { requestPolicy: 'network-only' }).toPromise();
    const { startPages, isRefreshing, Provider } = await import('../src/react.ts');
    const renders: string[] = [];
    function List() {
      const feed = (startPages as unknown as (...args: unknown[]) => { pages: { text: string }[][] })(feedQuery, (offset = 0) => [{ offset, limit: 2 }, offset],
        (query: unknown) => (query as { todoList: { text: string }[] }).todoList, (page: unknown[], offset = 0) => (page.length === 2 ? (offset as number) + 2 : null));
      const text = `list: ${feed.pages.flat().map((row) => row.text).join(',')}${isRefreshing(feed) ? ' [refreshing]' : ''};`;
      renders.push(text);
      return react.createElement('p', null, text);
    }
    const { container, errors } = hydrate('react', 'list: t1,t2;', react.createElement(Provider, { value: client }, react.createElement(react.Suspense, { fallback: 'Loading' }, react.createElement(List))));
    await until(() => expect(renders[0]).toBe('list: t1,t2;'));
    await until(() => expect(container.textContent).toBe('list: t1,t2 [refreshing];'));
    expect(log.filter((entry) => entry.kind === 'query' || entry.kind === 'page').length).toBeGreaterThan(1);
    held.release();
    await again;
    await until(() => expect(container.textContent).toBe('list: t1,t2;'));
    expect(errors).toEqual([]);
  });
});
