/**
 * What client components fetch while a server renders them to HTML, sent in the HTML it
 * streams (a script ahead of it, through the framework's way to insert HTML: Next.js's
 * `useServerInsertedHTML`), whichever client `<Hydrate>` has: the tab's client for its
 * config, or one the app provides in a urql Provider (made by `connect(options)`). The
 * script is named for the boundary's tab, and the browser's client under that boundary
 * reads it. Two renders on one server never send each other's results. The server half
 * runs first, without a DOM, as a server does.
 */
import { PassThrough } from 'node:stream';
import { cacheExchange, fetchExchange, type Client } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { createElement, Suspense, type ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import { HydrateClient } from '../src/hydrate-client.ts';
import { tabId, type BrowserClientConfig } from '../src/hydration.ts';
import { Provider, startQuery } from '../src/react.ts';
import { gate } from './optimistic.ts';
import { createServer } from './scenarios.ts';
import { resetHydration } from '../src/testing.ts';

// Each test is a new page for <Hydrate> (see resetHydration).
afterEach(resetHydration);

/** The framework's way to insert HTML: one per request, in a context, as Next.js gives it (`ServerInsertedHTMLContext`). */
vi.mock('@tactiql/runtime/insert-html', async () => {
  const { createContext, useContext } = await import('react');
  const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
  return { Inserting, useInsertHTML: () => useContext(Inserting) };
});
// @ts-expect-error: only the mock above has it.
const { Inserting } = (await import('@tactiql/runtime/insert-html')) as {
  Inserting: import('react').Context<((render: () => unknown) => void) | undefined>;
};

const definition: CompiledDefinition = {
  arity: 1,
  artifact: {
    kind: 'query',
    name: 'ClientOnlyTodosQuery',
    id: 'client-only-todos',
    document: 'query ClientOnlyTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  },
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: { text: string }[] }).todos,
};

function List({ limit }: { limit: number }) {
  const todos = startQuery(definition, limit) as { text: string }[];
  return createElement('p', null, todos.map((todo) => todo.text).join(' '));
}

/** The browser's config of the boundary: the server's client fetches its `serverUrl`. */
const config: BrowserClientConfig = { url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false };
const caches = [
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const;

/** Renders a tree as one request of a server: its HTML, and the scripts its inserted HTML sent. */
function renderRequest(tree: ReactNode): Promise<{ html: string; scripts: string[] }> {
  const renders: (() => unknown)[] = [];
  const insert = (render: () => unknown) => void renders.push(render);
  const scripts = () =>
    renders
      .map((render) => render() as { type: string; props: { dangerouslySetInnerHTML: { __html: string } } } | null)
      .filter((element) => element !== null)
      .map((element) => element!.props.dangerouslySetInnerHTML.__html);
  const sent: string[] = [];
  return new Promise((resolve, reject) => {
    const sink = new PassThrough();
    let html = '';
    sink.setEncoding('utf8');
    sink.on('data', (text: string) => (html += text));
    sink.on('end', () => resolve({ html, scripts: sent }));
    sink.on('error', reject);
    const stream = renderToPipeableStream(createElement(Inserting.Provider, { value: insert }, tree), {
      onAllReady: () => {
        // What a framework does as it flushes: the scripts go ahead of the HTML.
        sent.push(...scripts());
        stream.pipe(sink);
      },
      onError: reject,
    });
  });
}

const boundary = (client: Client | undefined, limit: number) => {
  const below = createElement(
    HydrateClient,
    { config, results: {}, sentAt: Date.now() },
    createElement(Suspense, { fallback: 'loading' }, createElement(List, { limit })),
  );
  return client ? createElement(Provider, { value: client }, below) : below;
};

/** Scripts the server half sent, for the browser half. */
const streamed: Record<string, string[]> = {};

afterEach(() => vi.restoreAllMocks());

describe('on the server', () => {
  it.each(caches)(
    "a client from a urql Provider made by connect(options): the script sends its result, named for the boundary's tab (%s)",
    async (name, cache) => {
      const server = createServer();
      const client = connect({
        url: 'http://localhost/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        exchanges: [cache(), fetchExchange],
      }).client;
      const { html, scripts } = await renderRequest(boundary(client, 1));
      expect(html).toContain('<p>t1</p>');
      expect(server.requests).toHaveLength(1);
      expect(scripts).toHaveLength(1);
      expect(scripts[0]).toContain(`"tab":${JSON.stringify(tabId(config))}`);
      expect(scripts[0]).toContain('t1');
      streamed[`provider ${name}`] = scripts;
    },
  );

  it("the tab's client for the config (no Provider) streams as before", async () => {
    const server = createServer();
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = server.fetch as typeof fetch;
    try {
      const { html, scripts } = await renderRequest(boundary(undefined, 2));
      expect(html).toContain('<p>t1 t2</p>');
      expect(scripts).toHaveLength(1);
      streamed.tab = scripts;
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });

  it.each(caches)(
    "two renders at once, each with its own Provider client: each script holds its own render's result only (%s)",
    async (_name, cache) => {
      const first = createServer();
      const second = createServer();
      second.revise(' (second)');
      const held = gate();
      first.delay = () => 0;
      const slowFetch: typeof fetch = async (url, init) => (
        await held.promise,
        first.fetch(url as string, init as RequestInit)
      );
      const one = connect({
        url: 'http://localhost/graphql',
        fetch: slowFetch,
        preferGetMethod: false,
        exchanges: [cache(), fetchExchange],
      }).client;
      const two = connect({
        url: 'http://localhost/graphql',
        fetch: second.fetch,
        preferGetMethod: false,
        exchanges: [cache(), fetchExchange],
      }).client;
      const pendingOne = renderRequest(boundary(one, 1));
      const pendingTwo = renderRequest(boundary(two, 1));
      const doneTwo = await pendingTwo;
      held.release();
      const doneOne = await pendingOne;
      expect(doneOne.html).toContain('<p>t1</p>');
      expect(doneTwo.html).toContain('<p>t1 (second)</p>');
      expect(doneOne.scripts.join()).not.toContain('(second)');
      expect(doneTwo.scripts.join()).toContain('(second)');
    },
  );

  it('a client made once for every render (module level): from its second request on, each renders from a client of its own and streams only its own results, said once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    const fetchBefore = globalThis.fetch;
    // The boundary's own client fetches the config's serverUrl with the global fetch.
    globalThis.fetch = server.fetch as typeof fetch;
    try {
      const shared = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false }).client;
      const first = await renderRequest(boundary(shared, 1));
      expect(first.scripts).toHaveLength(1);
      const second = await renderRequest(boundary(shared, 2));
      const third = await renderRequest(boundary(shared, 3));
      expect(second.html).toContain('<p>t1 t2</p>');
      expect(third.html).toContain('<p>t1 t2 t3</p>');
      // Each request's script holds its own query's result, never another's (a text as the script
      // quotes it, inside the result's JSON: the request's id is base 36 and may hold "t3" itself).
      expect(second.scripts).toHaveLength(1);
      expect(third.scripts).toHaveLength(1);
      expect(second.scripts[0]).toContain('\\"t2\\"');
      expect(second.scripts[0]).not.toContain('\\"t3\\"');
      expect(third.scripts[0]).toContain('\\"t3\\"');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('serves more than one server request');
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });
});

describe('in the browser', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');

  beforeAll(async () => {
    // One process plays server and browser here: the server's renderer leaves the context
    // values of its last render in place (a server never runs the browser's), and a render
    // without providers takes them back.
    await renderRequest(createElement('p'));
    const { Window } = await import('happy-dom');
    const window = new Window({ url: 'http://localhost/' });
    for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
      Object.defineProperty(globalThis, key, {
        value: key === 'window' ? window : window[key],
        configurable: true,
        writable: true,
      });
    }
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });

  const render = async (tree: ReactNode) => {
    const container = document.createElement('div');
    const root = ReactDOM.createRoot(container as unknown as Element);
    await React.act(async () => root.render(tree));
    return { container, root };
  };

  it('a streamed script removes its element once it ran: its results are in the list, its text is not in the document', async () => {
    const scripts = streamed['provider document cache'];
    expect(scripts).toBeDefined();
    // A page of its own that runs its scripts, as a browser does (the window is the scripts' global).
    const { Window } = await import('happy-dom');
    const page = new Window({
      url: 'http://localhost/',
      settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true },
    });
    try {
      const element = page.document.createElement('script');
      element.textContent = scripts![0]!;
      page.document.body.appendChild(element);
      // The scripts' global (symbol-keyed members are not mirrored onto the Window object).
      const list = (page as unknown as { eval(code: string): unknown }).eval(
        'globalThis[Symbol.for("tactiql.streamed")]',
      ) as { results: Record<string, unknown> }[] | undefined;
      expect(list).toHaveLength(1);
      expect(JSON.stringify(list![0]!.results)).toContain('t1');
      expect(element.isConnected).toBe(false);
      expect(page.document.documentElement.outerHTML).not.toContain('t1');
    } finally {
      await page.happyDOM.close();
    }
  });

  it.each(caches)(
    'a Provider client under <Hydrate> reads what the server streamed for the boundary, without asking again (%s)',
    async (name, cache) => {
      const scripts = streamed[`provider ${name}`];
      expect(scripts).toBeDefined();
      for (const script of scripts!) new Function(script)();
      const server = createServer();
      const client = connect({
        url: '/graphql',
        fetch: server.fetch,
        preferGetMethod: false,
        exchanges: [cache(), fetchExchange],
      }).client;
      const { container, root } = await render(boundary(client, 1));
      expect(container.textContent).toBe('t1');
      expect(server.requests).toEqual([]);
      await React.act(async () => root.unmount());
    },
  );

  it("the tab's client reads what was streamed for it, as before", async () => {
    for (const script of streamed.tab!) new Function(script)();
    const server = createServer();
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = server.fetch as typeof fetch;
    try {
      const { container, root } = await render(boundary(undefined, 2));
      expect(container.textContent).toBe('t1 t2');
      expect(server.requests).toEqual([]);
      await React.act(async () => root.unmount());
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });
});
