/**
 * Query call sites at their edges: an in-flight preload read by a network-only render, the
 * refetch of a feed that did not change, polling turned off and on, refetch of a
 * definition's scalar result, `isStale` of a definition's list under `keepPrevious`, and
 * hydration of a `cache-and-network` definition without a second request. React and
 * Preact, urql's document cache and Graphcache.
 */
import { Window } from 'happy-dom';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Client, cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import { PassThrough } from 'node:stream';
import type { OperationArtifact, Pages } from '../src/index.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { createServer, quiet, until } from './scenarios.ts';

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

const definition: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'ReviewTodosQuery',
    id: 'review',
    document: 'query ReviewTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
  let id = framework === 'react' ? 900 : 1000;

  async function mount() {
    const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
    const commit = (tree: any) => (root ? root.render(tree) : preact.render(tree, container));
    clear.push(() => {
      if (root) root.unmount();
      else preact.render(null, container);
      container.remove();
    });
    const text = () => container.textContent;
    const render = (client: Client, component: any, props: Record<string, unknown> = {}) =>
      commit(
        jsx(
          bindings.Provider,
          { value: client },
          jsx(
            bindings.QueryBoundary,
            { pending: jsx('p', null, 'Loading'), fallback: jsx('p', null, 'Error') },
            jsx(Suspense, { fallback: jsx('p', null, 'Loading') }, jsx(component, props)),
          ),
        ),
      );
    return { bindings, render, text };
  }

  describe.each([
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_cache, cache) => {
    it('uses an in-flight preload once when a network-only reader mounts', async () => {
      const { bindings, render, text } = await mount();
      const server = createServer(2);
      // The preload's answer waits until the reader has mounted: the test is about the request in flight.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      server.hold = () => held;
      const client = server.client(cache());
      const limit = ++id;
      function List() {
        const rows = bindings.startQuery(definition, limit, { requestPolicy: 'network-only' }) as { text: string }[];
        return jsx('p', null, rows.map((row) => row.text).join(','));
      }
      const preloading = connect(client).preload(definition, limit);
      await until(() => expect(server.requests).toHaveLength(1));
      render(client, List);
      await until(() => expect(text()).toBe('Loading'));
      expect(server.requests).toHaveLength(1);
      release();
      await preloading;
      await until(() => expect(text()).toBe('t1,t2'));
      await quiet();
      expect(server.requests).toHaveLength(1);
    });

    it('settles refetch of an unchanged feed', async () => {
      const { bindings, render, text } = await mount();
      const server = createServer(2);
      const client = server.client(cache());
      const artifact: OperationArtifact = {
        kind: 'query',
        name: 'ReviewFeedQuery',
        id: 'review-feed',
        document: 'query ReviewFeedQuery($offset: Int!) { todoList(offset: $offset, limit: 1) { __typename id text } }',
        typenames: ['Todo'],
      };
      type Page = { text: string }[];
      let feed: Pages<unknown>;
      function List() {
        feed = bindings.startPages(
          artifact,
          (offset = 0) => [{ offset }, offset],
          (query: unknown) => (query as { todoList: Page }).todoList,
          (_page: unknown, offset: unknown) => (offset === 0 ? 1 : null),
        );
        return jsx(
          'p',
          null,
          (feed.pages as Page[])
            .flat()
            .map((row) => row.text)
            .join(','),
        );
      }
      render(client, List);
      await until(() => expect(text()).toBe('t1'));
      await feed!.loadMore();
      await until(() => expect(text()).toBe('t1,t2'));
      expect(server.responses).toBe(2);
      const outcome = await bindings.refetch(feed!).then(() => 'done');
      expect(outcome).toBe('done');
      expect(server.responses).toBe(4);
    });

    it('turns polling off and on without remounting', async () => {
      const { bindings, render, text } = await mount();
      const server = createServer(1);
      const client = server.client(cache());
      const limit = ++id;
      function List({ pollInterval }: { pollInterval?: number }) {
        const rows = bindings.startQuery(definition, limit, { pollInterval }) as { text: string }[];
        return jsx('p', null, rows[0]!.text);
      }
      render(client, List, { pollInterval: 30 });
      await until(() => expect(text()).toBe('t1'));
      await until(() => expect(server.requests.length).toBeGreaterThan(1));
      render(client, List);
      // Requests end once the render without an interval is on screen, whenever that is; a poll left on never lets this end.
      for (let last = -1; last !== server.requests.length;) {
        last = server.requests.length;
        await quiet(120);
      }
      server.revise('!');
      render(client, List, { pollInterval: 30 });
      await until(() => expect(text()).toBe('t1!'));
    });

    it('refetches a definition returning a scalar', async () => {
      const { bindings, render, text } = await mount();
      const server = createServer(1);
      const client = server.client(cache());
      const limit = ++id;
      const title: CompiledDefinition = {
        ...definition,
        read: (data) => (data as { todos: { text: string }[] }).todos[0]?.text,
      };
      // Compiled code passes a handle with a call whose result the helpers are given: a string has no identity.
      let handle: object | undefined;
      function Title() {
        handle = {};
        const result = bindings.startQuery(title, limit, undefined, handle);
        return jsx('p', null, result);
      }
      render(client, Title);
      await until(() => expect(text()).toBe('t1'));
      server.revise('!');
      await bindings.refetch(handle);
      await until(() => expect(text()).toBe('t1!'));
    });

    it('updates isStale on a definition that returns a list during keepPrevious', async () => {
      const { bindings, render, text } = await mount();
      const server = createServer(2);
      server.delay = (_number, variables) => (variables.limit === limit + 1 ? 250 : 5);
      const client = server.client(cache());
      const limit = ++id;
      id++;
      function List({ limit }: { limit: number }) {
        const rows = bindings.startQuery(definition, limit, { keepPrevious: true }) as { text: string }[];
        return jsx('p', null, `${rows.map((row) => row.text).join(',')}:${bindings.isStale(rows)}`);
      }
      render(client, List, { limit });
      await until(() => expect(text()).toBe('t1,t2:false'));
      server.revise('!');
      render(client, List, { limit: limit + 1 });
      await until(() => expect(server.requests).toHaveLength(2));
      await until(() => expect(text()).toBe('t1,t2:true'), 180);
      await until(() => expect(text()).toBe('t1!,t2!:false'));
    });
  });
});

describe.each(['react', 'preact'] as const)('%s server rendering', (framework) => {
  it('hydrates a cache-and-network definition without a second network request', async () => {
    const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
    const server = createServer(2);
    function List() {
      const rows = bindings.startQuery(definition, 1800, { requestPolicy: 'cache-and-network' }) as { text: string }[];
      return jsx('p', null, rows.map((row) => row.text).join(','));
    }
    const app = (client: Client) =>
      jsx(bindings.Provider, { value: client }, jsx(Suspense, { fallback: 'Loading' }, jsx(List)));
    const makeClient = (ssr: ReturnType<typeof ssrExchange>) =>
      new Client({
        url: 'http://localhost/graphql',
        exchanges: [cacheExchange, ssr, fetchExchange],
        fetch: server.fetch,
        preferGetMethod: false,
      });
    const rendering = ssrExchange({ isClient: false });
    const source = app(makeClient(rendering));
    let markup: string;
    if (framework === 'react') {
      const { renderToPipeableStream } = await import('react-dom/server');
      markup = await new Promise<string>((resolve, reject) => {
        const output = new PassThrough();
        let data = '';
        output.setEncoding('utf8').on('data', (text: string) => {
          data += text;
        });
        output.on('end', () => resolve(data));
        output.on('error', reject);
        // No clock of its own: a render that never ends is the test's limit to catch (a deadline here
        // aborted a slow but right render on a busy machine).
        const stream = renderToPipeableStream(source, { onAllReady: () => stream.pipe(output), onError: reject });
      });
    } else {
      const { renderToStringAsync } = await import('preact-render-to-string');
      markup = await renderToStringAsync(source);
    }

    expect(markup).toContain('<p>t1,t2</p>');
    expect(server.requests).toHaveLength(1);
    server.revise('!');
    const restored = ssrExchange({ isClient: true, initialState: rendering.extractData() });
    const element = document.createElement('div');
    document.body.appendChild(element);
    element.innerHTML = markup;
    let committed = false;
    const onCommit = framework === 'react' ? react.useEffect : (await import('preact/hooks')).useEffect;
    function Commit() {
      onCommit(() => {
        committed = true;
      }, []);
      return null;
    }
    const tree = jsx(
      framework === 'react' ? react.Fragment : preact.Fragment,
      null,
      app(makeClient(restored)),
      jsx(Commit),
    );
    const root = framework === 'react' ? reactDOM.hydrateRoot(element, tree) : undefined;
    if (!root) preact.hydrate(tree, element);
    clear.push(() => {
      if (root) root.unmount();
      else preact.render(null, element);
      element.remove();
    });
    await until(() => expect(committed).toBe(true));
    await until(() => expect(element.textContent).toBe('t1,t2'));
    await quiet();
    expect(element.textContent).toBe('t1,t2');
    expect(server.requests).toHaveLength(1);
  });
});
