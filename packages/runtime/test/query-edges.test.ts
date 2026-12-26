/**
 * Query call sites at their edges: an in-flight preload read by a network-only render,
 * polling turned off and on, `isStale` of a definition's list under `keepPrevious`, and
 * hydration of a `cache-and-network` definition without a second request. React and
 * Preact, urql's document cache and Graphcache.
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Client, cacheExchange, fetchExchange, ssrExchange } from '@urql/core';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { createServer, quiet, until } from './scenarios.ts';
import { frameworks, mount as mountView } from './framework-views.ts';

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

describe.each(frameworks)('%s', (framework) => {
  let id = framework === 'react' ? 900 : 1000;

  function mount() {
    const view = mountView(framework);
    clear.push(view.unmount);
    const render = (client: Client, component: unknown, props: Record<string, unknown> = {}) =>
      view.render(client, view.h(component, props));
    return { ...view, render };
  }

  describe.each([
    ['document cache', (): true => true],
    ['Graphcache', () => graphcache()],
  ] as const)('%s', (_cache, cache) => {
    it('uses an in-flight preload once when a network-only reader mounts', async () => {
      const { bindings, h, render, text } = mount();
      const server = createServer(2);
      // The preload's answer waits until the reader has mounted: the test is about the request in flight.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      server.hold = () => held;
      const client = server.client(cache());
      const limit = ++id;
      function List() {
        const rows = bindings.startQuery(definition, limit, { requestPolicy: 'network-only' }) as { text: string }[];
        return h('p', null, rows.map((row) => row.text).join(','));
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

    it('turns polling off and on without remounting', async () => {
      const { bindings, h, render, text } = mount();
      const server = createServer(1);
      const client = server.client(cache());
      const limit = ++id;
      function List({ pollInterval }: { pollInterval?: number }) {
        const rows = bindings.startQuery(definition, limit, { pollInterval }) as { text: string }[];
        return h('p', null, rows[0]!.text);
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

    it('updates isStale on a definition that returns a list during keepPrevious', async () => {
      const { bindings, h, render, text } = mount();
      const server = createServer(2);
      server.delay = (_number, variables) => (variables.limit === limit + 1 ? 250 : 5);
      const client = server.client(cache());
      const limit = ++id;
      id++;
      function List({ limit }: { limit: number }) {
        const rows = bindings.startQuery(definition, limit, { keepPrevious: true }) as { text: string }[];
        return h('p', null, `${rows.map((row) => row.text).join(',')}:${bindings.isStale(rows)}`);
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

describe.each(frameworks)('%s server rendering', (framework) => {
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
