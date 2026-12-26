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
import { createDeferServer, gate as deferGate } from './incremental.ts';
import { todoFeed, todoPage } from './later.ts';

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
  document:
    'query RestoredFeedQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/**
 * A browser client restoring what a server rendered (`fetched` with the server's client), its
 * request log, and a gate that holds the refresh's answer.
 */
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
  const client = make(
    ssrExchange({ isClient: true, initialState: rendering.extractData(), staleWhileRevalidate: true }),
  );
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
    const root = reactDOM.hydrateRoot(container as unknown as Element, tree as never, {
      onRecoverableError: (error) => void errors.push(error),
    });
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
    const shownText = server.todos
      .slice(0, limit)
      .map((todo) => todo.text)
      .join(' ');
    const { startQuery, isRefreshing, Provider } = await bindings();
    const renders: string[] = [];
    function List() {
      const data = startQuery(todos, limit);
      const text = `${texts(data)}${isRefreshing(data) ? ' [refreshing]' : ''}`;
      renders.push(text);
      return jsx('p', null, text);
    }
    const { container, errors } = hydrate(
      framework,
      shownText,
      jsx(Provider, { value: client }, jsx(Suspense, { fallback: 'Loading' }, jsx(List, null))),
    );
    await until(() => expect(renders[0]).toBe(shownText));
    await until(() => expect(container.textContent).toBe(`${shownText} [refreshing]`));
    held.release();
    await until(() => expect(container.textContent).toBe(shownText));
    expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([
      expect.stringMatching(/^query session_todosQuery \(stale: restored\)/),
    ]);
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
    const { server, client, log, held } = await restored((made) =>
      made.query(toDocument(feedQuery), { offset: 0, limit }).toPromise(),
    );
    const shown = server.todos
      .slice(0, limit)
      .map((todo) => todo.text)
      .join(',');
    const { startPages, isRefreshing, Provider } =
      framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
    const renders: string[] = [];
    function List() {
      const feed = (startPages as unknown as (...args: unknown[]) => { pages: { text: string }[][] })(
        feedQuery,
        (offset = 0) => [{ offset, limit }, offset],
        (query: unknown) => (query as { todoList: { text: string }[] }).todoList,
        (page: unknown[], offset = 0) => (page.length === limit ? (offset as number) + limit : null),
      );
      const text = `list: ${feed.pages
        .flat()
        .map((row) => row.text)
        .join(',')}${isRefreshing(feed) ? ' [refreshing]' : ''};`;
      renders.push(text);
      return jsx('p', null, text);
    }
    const { container, errors } = hydrate(
      framework,
      `list: ${shown};`,
      jsx(Provider, { value: client }, jsx(Suspense, { fallback: 'Loading' }, jsx(List, null))),
    );
    // The refresh is held: a render that suspended until it answers renders nothing meanwhile.
    await until(() => expect(renders[0]).toBe(`list: ${shown};`));
    await until(() => expect(container.textContent).toBe(`list: ${shown} [refreshing];`));
    expect(container.textContent).not.toContain('Loading');
    held.release();
    await until(() => expect(container.textContent).toBe(`list: ${shown};`));
    expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([
      expect.stringMatching(/^page RestoredFeedQuery \(stale: restored\)/),
    ]);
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
    const { startQuery, isRefreshing, Provider } =
      framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    function List() {
      const data = startQuery(todos, limit);
      return jsx('p', null, `${texts(data)}${isRefreshing(data) ? ' [refreshing]' : ''}`);
    }
    const tree = jsx(
      Provider,
      { value: client },
      jsx(framework === 'react' ? react.Suspense : preactCompat.Suspense, { fallback: 'Loading' }, jsx(List, null)),
    );
    const shownText = server.todos
      .slice(0, limit)
      .map((todo) => todo.text)
      .join(' ');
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
      const feed = (startPages as unknown as (...args: unknown[]) => { pages: { text: string }[][] })(
        feedQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query: unknown) => (query as { todoList: { text: string }[] }).todoList,
        (page: unknown[], offset = 0) => (page.length === 2 ? (offset as number) + 2 : null),
      );
      const text = `list: ${feed.pages
        .flat()
        .map((row) => row.text)
        .join(',')}${isRefreshing(feed) ? ' [refreshing]' : ''};`;
      renders.push(text);
      return react.createElement('p', null, text);
    }
    const { container, errors } = hydrate(
      'react',
      'list: t1,t2;',
      react.createElement(
        Provider,
        { value: client },
        react.createElement(react.Suspense, { fallback: 'Loading' }, react.createElement(List)),
      ),
    );
    await until(() => expect(renders[0]).toBe('list: t1,t2;'));
    await until(() => expect(container.textContent).toBe('list: t1,t2 [refreshing];'));
    expect(log.filter((entry) => entry.kind === 'query' || entry.kind === 'page').length).toBeGreaterThan(1);
    held.release();
    await again;
    await until(() => expect(container.textContent).toBe('list: t1,t2;'));
    expect(errors).toEqual([]);
  });
});

/**
 * A query and a feed whose operation has a part (`@defer`, a `<Later>`), restored from what the
 * server rendered: the server's response complete, its part in. The hydrating render shows the
 * restored data and the part's children (nothing waits for the refresh), the refresh's first
 * part leaves the part on screen, and the call site is refreshing until the refresh's last part.
 */
describe.each(['react', 'preact'] as const)('a part over restored data (%s)', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
  /** urql asks a restored key again once per module: each framework restores todos of its own. */
  const todo =
    framework === 'react'
      ? { id: 't1', offset: 0, text: 'first', comments: 'hello' }
      : { id: 't2', offset: 1, text: 'second', comments: 'hi,yo' };

  async function restoredInParts(artifact: OperationArtifact, variables: Record<string, unknown>) {
    const server = createDeferServer();
    const make = (ssr: ReturnType<typeof ssrExchange>) =>
      new Client({
        url: 'http://localhost/graphql',
        exchanges: [cacheExchange, ssr, fetchExchange],
        fetch: server.fetch,
        preferGetMethod: false,
      });
    const rendering = ssrExchange({ isClient: false });
    // The server's render waits for the whole response (it streams nothing): what it restores is complete.
    await new Promise<void>((resolve) => {
      const reader = make(rendering)
        .query(toDocument(artifact), variables)
        .subscribe(
          (result) => result.data && !result.hasNext && (resolve(), queueMicrotask(() => reader.unsubscribe())),
        );
    });
    const client = make(
      ssrExchange({ isClient: true, initialState: rendering.extractData(), staleWhileRevalidate: true }),
    );
    // The refresh's part is held: its first part comes, its comments do not until released.
    const held = deferGate();
    server.hold = (request) => (request === 1 ? held.promise : undefined);
    return { server, client, log: requestLog(client), held };
  }

  /** The server's HTML: the row's text, then the `<Later>`'s children in their Suspense boundary. */
  const html = (text: string, comments: string) =>
    framework === 'react'
      ? renderToString(
          react.createElement(
            react.Suspense,
            { fallback: 'Loading' },
            react.createElement(
              'p',
              null,
              text,
              react.createElement(react.Suspense, { fallback: 'comments…' }, comments),
            ),
          ),
        )
      : preactRender(
          preact.h(
            preactCompat.Suspense as never,
            { fallback: 'Loading' },
            preact.h('p', null, text, preact.h(preactCompat.Suspense as never, { fallback: 'comments…' }, comments)),
          ),
        );

  async function check(
    artifact: OperationArtifact,
    read: (bindings: any) => { rows: { id: string; text: string }[]; refreshing: boolean },
    line: RegExp,
  ) {
    const bindings: any = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const variables = artifact === todoFeed ? { offset: todo.offset, limit: 1 } : { id: todo.id };
    const { client, log, held, server } = await restoredInParts(artifact, variables);
    const renders: string[] = [];
    let pending = 0;
    function Pending() {
      pending++;
      return 'comments…';
    }
    function Comments({ row }: { row: { comments: { body: string }[] } }) {
      const text = `comments: ${row.comments.map((comment) => comment.body).join(',')}`;
      renders.push(text);
      return text;
    }
    let attempts = 0;
    let shownAt = 0;
    function Page() {
      attempts++;
      const { rows, refreshing } = read(bindings);
      shownAt ||= attempts;
      const text = `list: ${rows.map((row) => row.text).join(',')}${refreshing ? ' [refreshing]' : ''}; `;
      renders.push(text);
      const parts = rows.map((row) => ({
        label: artifact.parts![0]!.label,
        of: row,
        has: [
          ['comments', '*', 'body'],
          ['comments', '*', 'id'],
        ],
      }));
      return jsx(
        'p',
        null,
        text,
        jsx(
          bindings.Later,
          { pending: jsx(Pending, null), fallback: (error: Error) => `failed: ${error.message}`, $parts: parts },
          ...rows.map((row) => jsx(Comments, { key: row.id, row })),
        ),
      );
    }
    const shown = `list: ${todo.text}; `;
    const container = document.createElement('div');
    container.innerHTML = html(shown, `comments: ${todo.comments}`);
    document.body.appendChild(container);
    const errors: unknown[] = [];
    const tree = jsx(bindings.Provider, { value: client }, jsx(Suspense, { fallback: 'Loading' }, jsx(Page, null)));
    if (framework === 'react') {
      const root = reactDOM.hydrateRoot(container as unknown as Element, tree as never, {
        onRecoverableError: (error) => void errors.push(error),
      });
      clear.push(() => root.unmount());
    } else {
      preact.hydrate(tree as never, container as never);
      clear.push(() => preact.render(null, container as never));
    }
    clear.push(
      () => container.remove(),
      () => held.release(),
    );
    // Nothing waits for the refresh: the first render shows the restored data (it did not suspend), its part in.
    // React's hydrating render says no refresh, as the HTML does; Preact cannot tell that render from a later
    // one, and a feed's refresh is on its way as its first page is read (a query's goes out once it mounts).
    await until(() =>
      expect(renders[0]).toBe(
        framework === 'preact' && artifact === todoFeed ? `list: ${todo.text} [refreshing]; ` : shown,
      ),
    );
    expect(shownAt).toBe(1);
    await until(() =>
      expect(container.textContent).toBe(`list: ${todo.text} [refreshing]; comments: ${todo.comments}`),
    );
    // The refresh's first part (no comments yet) leaves the part on screen.
    await until(() => expect(server.payloads[1]?.length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toBe(`list: ${todo.text} [refreshing]; comments: ${todo.comments}`);
    held.release();
    await until(() => expect(container.textContent).toBe(`list: ${todo.text}; comments: ${todo.comments}`));
    expect(pending).toBe(0);
    expect(container.textContent).not.toContain('Loading');
    expect(log.filter((entry) => entry.outcome === 'network').map(lineOf)).toEqual([expect.stringMatching(line)]);
    expect(errors).toEqual([]);
  }

  it('a query: shows the restored data and its part as it hydrates, asks again once, and is refreshing until the last part', async () => {
    await check(
      todoPage,
      (bindings) => {
        const data = bindings.startQuery(todoPage, { id: todo.id });
        return { rows: [data.todo], refreshing: bindings.isRefreshing(data) };
      },
      /^query TodoPageQuery \(stale: restored\)/,
    );
  });

  it('a feed: shows the restored page and its part as it hydrates, asks again once, and is refreshing until the last part', async () => {
    await check(
      todoFeed,
      (bindings) => {
        const feed = bindings.startPages(
          todoFeed,
          (offset = todo.offset) => [{ offset, limit: 1 }, offset],
          (query: { todoList: unknown[] }) => query.todoList,
          () => undefined,
        );
        return { rows: feed.pages.flat(), refreshing: bindings.isRefreshing(feed) };
      },
      /^page TodoFeed_todoListPagesQuery \(stale: restored\)/,
    );
  });
});
