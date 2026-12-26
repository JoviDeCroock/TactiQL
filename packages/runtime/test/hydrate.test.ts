/**
 * Server components: `connect(options)` on the server records what definitions fetch,
 * `<Hydrate>` sends it, and the tab's client restores it so that a client component's
 * `startQuery(definition, arg)` renders it without a request and without suspending.
 * The server half runs first, without a DOM, as a server does.
 */
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequest } from '@urql/core';
import { beforeAll, describe, expect, it, afterEach } from 'vitest';
import { connect, type CompiledDefinition, type CompiledFeedDefinition } from '../src/client.ts';
import { Hydrate } from '../src/hydrate.ts';
import { streamedScript, tabClient, tabId, type HydrationPayload, type SentResult } from '../src/hydration.ts';
import { guardSnapshot } from '../src/snapshot.ts';
import { mockClientOf, resetHydration, type SchemaTable } from '../src/testing.ts';
import { toDocument, type OperationArtifact } from '../src/index.ts';
import { createServer } from './scenarios.ts';
import { untilSteady } from '../../../vitest.shared.ts';

// Each test is a new page for <Hydrate> (see resetHydration).
afterEach(resetHydration);

interface Todo {
  id: string;
  text: string;
}

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'queries_todosQuery',
  id: 'todos',
  document: 'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** `defineQuery((query, limit: number) => query.todos({ limit }))`, read for `text`. */
const todos: CompiledDefinition = {
  artifact,
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

const keyOf = (limit: number) => String(createRequest(toDocument(artifact), { limit }).key);

const listArtifact: OperationArtifact = {
  kind: 'query',
  name: 'feeds_listPagesQuery',
  id: 'list',
  document:
    'query feeds_listPagesQuery($offset: Int!, $limit: Int!) { todoList_1: todoList(offset: $offset, limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
  keys: { Todo: ['id'] },
};

/** `definePages((query, offset = 0, size: number) => query.todoList({ offset, limit: size }), (page, offset) => ...)`. */
const list: CompiledFeedDefinition = {
  artifact: listArtifact,
  arity: 1,
  variables: (offset = 0, size) => [{ offset, limit: size }, offset],
  read: (data) => (data as { todoList_1: Todo[] }).todoList_1,
  next: (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : null),
  pages: true,
};
const listKeyOf = (offset: number) => String(createRequest(toDocument(listArtifact), { offset, limit: 2 }).key);

const tailArtifact: OperationArtifact = {
  ...listArtifact,
  name: 'feeds_tailPagesQuery',
  id: 'tail',
  document:
    'query feeds_tailPagesQuery($offset: Int!, $limit: Int!) { todoList_1: todoTail(skip: $offset, limit: $limit) { __typename id text } }',
};

/**
 * `list` read from its end: `definePages((query, offset = 0, size: number) => query.todoTail({ skip: offset, limit: size }),
 * { previous: (page, offset) => ... })` over the list's mirror (`todoTail`, the todos reversed, counted from its end).
 */
const tail: CompiledFeedDefinition = {
  artifact: tailArtifact,
  arity: 1,
  variables: (offset = 0, size) => [{ offset, limit: size }, offset],
  read: (data) => (data as { todoList_1: Todo[] }).todoList_1,
  previous: (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : null),
  pages: true,
};
const tailKeyOf = (offset: number) => String(createRequest(toDocument(tailArtifact), { offset, limit: 2 }).key);
const texts = (list: unknown) => (list as Todo[]).map((todo) => todo.text).join(' ');

/** What `<Hydrate>` renders: the client component and what it sends. */
const payloadOf = (element: unknown) => (element as { props: HydrationPayload & { children: unknown } }).props;

const server = createServer();
let sent: HydrationPayload | undefined;
/** What `<Hydrate>` sent of a feed definition's pages (see `list`). */
let sentFeed: HydrationPayload | undefined;
/** What `<Hydrate>` sent of a `{ previous }` feed definition's pages (see `tail`). */
let sentTail: HydrationPayload | undefined;
/** The script a server's inserted HTML sends with what a client component fetched (see `streamedScript`). */
let streamed: string | undefined;

/** A payload as a server sends it: each result fetched `age` milliseconds before it was sent. */
function payload(results: Record<string, unknown>, config: HydrationPayload['config'], age = 0): HydrationPayload {
  const sentAt = Date.now();
  const sentResults: Record<string, SentResult> = {};
  for (const [key, data] of Object.entries(results))
    sentResults[key] = { data: JSON.stringify(data), at: sentAt - age };
  return { results: sentResults, sentAt, config };
}
const todosOf = (...ids: string[]) => ({ todos_1: ids.map((id) => ({ __typename: 'Todo', id, text: id })) });

/** A fixture client for the same schema: `limit` todos, each text ending in `fixture`. */
const fixtureTable: SchemaTable = {
  roots: { query: 'Query' },
  types: { Query: { todos: '[Todo!]!' }, Todo: { id: 'ID!', text: 'String!' } },
  possibleTypes: {},
};
const fixtureAsked: number[] = [];
const fixtureClient = () =>
  mockClientOf(fixtureTable, {
    query: {
      todos: ({ limit }: { limit: number }) => (
        fixtureAsked.push(limit),
        Array.from({ length: limit }, (_, index) => ({ id: `t${index + 1}`, text: `t${index + 1}-fixture` }))
      ),
    },
  });

describe('connect(options) and <Hydrate> on the server', () => {
  it('sends the results of the definitions fetched and preloaded, once each, and no ad-hoc query', async () => {
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    expect(connect(api.client)).toBe(api);
    expect(texts(await api.fetch(todos, 2))).toBe('t1 t2');
    void api.preload(todos, 3);
    await api.query(
      artifact,
      () => [{ limit: 5 }, undefined],
      (data: unknown) => data,
    );
    // The preload is still on its way: <Hydrate> waits for it.
    const first = payloadOf(await Hydrate({ api, children: 'below' }));
    expect(Object.keys(first.results).sort()).toEqual([keyOf(2), keyOf(3)].sort());
    expect(JSON.parse(first.results[keyOf(3)]!.data!)).toEqual({
      todos_1: [
        { __typename: 'Todo', id: 't1', text: 't1' },
        { __typename: 'Todo', id: 't2', text: 't2' },
        { __typename: 'Todo', id: 't3', text: 't3' },
      ],
    });
    expect(first.config).toEqual({ url: 'http://localhost/graphql', preferGetMethod: false });
    expect(first.children).toBe('below');
    // A later one (in a Suspense boundary that streams later) sends what was fetched since.
    await api.fetch(todos, 1);
    const second = payloadOf(await Hydrate({ api, url: '/graphql' }));
    expect(Object.keys(second.results)).toEqual([keyOf(1)]);
    expect(second.config).toEqual({ url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false });
    sent = first;
  });

  it('sends the first page of a feed definition read with api.pages() or preloaded, and not its later pages', async () => {
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const pages: string[] = [];
    for await (const page of api.pages(list, 2)) pages.push(texts(page));
    expect(pages).toEqual(['t1 t2', 't3 t4', 't5 t6', 't7']);
    const first = payloadOf(await Hydrate({ api, children: null }));
    expect(Object.keys(first.results)).toEqual([listKeyOf(0)]);
    expect(JSON.parse(first.results[listKeyOf(0)]!.data!)).toEqual({
      todoList_1: [
        { __typename: 'Todo', id: 't1', text: 't1' },
        { __typename: 'Todo', id: 't2', text: 't2' },
      ],
    });
    const other = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    await other.preload(list, 2);
    expect(Object.keys(payloadOf(await Hydrate({ api: other, children: null })).results)).toEqual([listKeyOf(0)]);
    sentFeed = first;
  });

  it('sends page one of a { previous } feed definition (its end), read with api.pages() or preloaded, and not the earlier pages', async () => {
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    const pages: string[] = [];
    for await (const page of api.pages(tail, 2)) pages.push(texts(page));
    // Page one is the list's end, then each page before the one before: the todos reversed, read from the end.
    expect(pages).toEqual(['t2 t1', 't4 t3', 't6 t5', 't7']);
    const first = payloadOf(await Hydrate({ api, children: null }));
    expect(Object.keys(first.results)).toEqual([tailKeyOf(0)]);
    expect(JSON.parse(first.results[tailKeyOf(0)]!.data!)).toEqual({
      todoList_1: [
        { __typename: 'Todo', id: 't2', text: 't2' },
        { __typename: 'Todo', id: 't1', text: 't1' },
      ],
    });
    const other = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    await other.preload(tail, 2);
    expect(Object.keys(payloadOf(await Hydrate({ api: other, children: null })).results)).toEqual([tailKeyOf(0)]);
    sentTail = first;
  });

  it('sends a result again when the request fetched it again since (a boundary that streams later)', async () => {
    const api = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false });
    await api.fetch(todos, 2);
    const first = payloadOf(await Hydrate({ api, children: null }));
    expect(Object.keys(first.results)).toEqual([keyOf(2)]);
    expect(first.sentAt).toBeGreaterThanOrEqual(first.results[keyOf(2)]!.at);
    // Nothing new: nothing sent.
    expect(Object.keys(payloadOf(await Hydrate({ api, children: null })).results)).toEqual([]);
    server.revise('-new');
    await new Promise((resolve) => setTimeout(resolve, 2));
    expect(texts(await api.fetch(todos, 2))).toBe('t1-new t2-new');
    const again = payloadOf(await Hydrate({ api, children: null }));
    expect(JSON.parse(again.results[keyOf(2)]!.data!)).toMatchObject({
      todos_1: [{ text: 't1-new' }, { text: 't2-new' }],
    });
    expect(again.results[keyOf(2)]!.at).toBeGreaterThan(first.results[keyOf(2)]!.at);
    server.revise('');
  });

  it("records what the tab's client fetched while a server renders client components, for the HTML it streams", async () => {
    const client = tabClient({ url: '/graphql', serverUrl: 'http://localhost/graphql', preferGetMethod: false });
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = server.fetch as typeof fetch;
    try {
      await client.query(toDocument(artifact), { limit: 1 }).toPromise();
    } finally {
      globalThis.fetch = fetchBefore;
    }
    streamed = streamedScript(client);
    expect(streamed).toMatch(/^\(globalThis\[Symbol\.for\("tactiql\.streamed"\)\]\?\?=\[\]\)\.push\(/);
    // The browser's tab client is named by what the browser has: not the server's url.
    expect(streamed).toContain('"tab":"{\\"url\\":\\"/graphql\\",\\"preferGetMethod\\":false}"');
    expect(streamed).not.toContain('<');
    // Sent once.
    expect(streamedScript(client)).toBeUndefined();
  });

  it('sends what connect(mockClient()) fetched, as connect(options) does: a server screen of a test gets it as its api', async () => {
    const api = connect(fixtureClient());
    expect(texts(await api.fetch(todos, 2))).toBe('t1-fixture t2-fixture');
    const first = payloadOf(await Hydrate({ api, children: 'below' }));
    expect(Object.keys(first.results)).toEqual([keyOf(2)]);
    expect(JSON.parse(first.results[keyOf(2)]!.data!)).toEqual({
      todos_1: [
        { __typename: 'Todo', id: 't1', text: 't1-fixture' },
        { __typename: 'Todo', id: 't2', text: 't2-fixture' },
      ],
    });
    expect(first.config).toEqual({ url: 'http://tactiql.mock/graphql' });
  });

  it('says what to do when the api was made from a client of its own', async () => {
    const api = connect(server.client());
    await expect(Hydrate({ api })).rejects.toThrow(/connect\(options\)/);
  });
});

describe('guardSnapshot', () => {
  it('makes a read of a field the fragment does not select throw, as the guard does', () => {
    const todo = guardSnapshot(
      { __typename: 'Todo', id: 't1', text: 'Hi', author: { name: 'Ada' } },
      'Status_todo',
    ) as Record<string, any>;
    expect(todo.text).toBe('Hi');
    expect(todo.author.name).toBe('Ada');
    expect(() => todo.done).toThrow(/"done" was read from the data of Status_todo \(props from a server component\)/);
    expect(() => todo.author.avatar).toThrow(/"avatar"/);
    expect(JSON.stringify(todo)).toBe('{"__typename":"Todo","id":"t1","text":"Hi","author":{"name":"Ada"}}');
    expect(guardSnapshot(null, 'Status_todo')).toBe(null);
  });

  it('checks what a promise prop resolves to (read with use()), and hands back one promise for one promise', async () => {
    const sent = Promise.resolve({ __typename: 'Todo', id: 't1', text: 'Hi' });
    const promise = guardSnapshot(sent, 'Reader_todo');
    // React's use() tracks a promise by its identity: every render must get the same one.
    expect(guardSnapshot(sent, 'Reader_todo')).toBe(promise);
    const todo = (await promise) as Record<string, any>;
    expect(todo.text).toBe('Hi');
    expect(() => todo.done).toThrow(/"done" was read from the data of Reader_todo \(props from a server component\)/);
    // A promise of a list, or of null, comes through.
    expect(await guardSnapshot(Promise.resolve(null), 'Reader_todo')).toBe(null);
    expect(() => (guardSnapshot([{ __typename: 'Todo', id: 't1' }], 'Reader_todo') as any)[0].done).toThrow(/"done"/);
  });
});

describe('the tab client (React)', () => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');
  let bindings: typeof import('../src/react.ts');
  let HydrateClient: typeof import('../src/hydrate-client.ts').HydrateClient;
  /** Every request the browser sends; the tab's client has only a url, so it uses the global `fetch`. */
  const requests: string[] = [];

  // After the server half: react-dom decides whether it can use the DOM when it loads.
  beforeAll(async () => {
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
    bindings = await import('../src/react.ts');
    ({ HydrateClient } = await import('../src/hydrate-client.ts'));
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      requests.push(JSON.parse(String(init?.body)).operationName);
      return server.fetch('http://localhost/graphql', init as RequestInit);
    }) as typeof fetch;
  });
  // Loosely typed: the test hands its components props the overloads cannot pair.
  const createElement = (type: unknown, props?: object | null, ...children: unknown[]) =>
    (React.createElement as (...rest: unknown[]) => import('react').ReactElement)(type, props, ...children);
  const act = (callback: () => unknown) => React.act(callback as never);
  // Work an async act scope queues runs when the scope ends: each look lets React work first.
  const turn = () => act(async () => new Promise((resolve) => setTimeout(resolve, 2)));
  /** Looks until `check` passes however long a loaded machine takes, then checks again after a quiet `ms` (untilSteady). */
  const steady = (check: () => void, ms = 50) =>
    untilSteady(check, {
      turn,
      timeout: 5_000,
      quiet: () => act(async () => new Promise((resolve) => setTimeout(resolve, ms))),
    });

  const render = async (tree: unknown) => {
    const container = document.createElement('div');
    const root = ReactDOM.createRoot(container as unknown as Element);
    await act(async () => root.render(tree as never));
    return { container, root };
  };

  function Texts({ limit }: { limit: number }) {
    return texts(bindings.startQuery(todos, limit));
  }

  it('renders what <Hydrate> sent without a request and without suspending, nested ones too', async () => {
    expect(sent).toBeDefined();
    const { container, root } = await render(
      createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(
          HydrateClient,
          { results: { [keyOf(2)]: sent!.results[keyOf(2)]! }, sentAt: sent!.sentAt, config: sent!.config },
          createElement(Texts, { limit: 2 }),
          ' / ',
          createElement(
            HydrateClient,
            { results: { [keyOf(3)]: sent!.results[keyOf(3)]! }, sentAt: sent!.sentAt, config: sent!.config },
            createElement(Texts, { limit: 3 }),
          ),
        ),
      ),
    );
    expect(container.textContent).toBe('t1 t2 / t1 t2 t3');
    expect(requests).toEqual([]);
    // Another <Hydrate> in the tab uses the same client: what it has is in its cache.
    const again = await render(
      createElement(
        HydrateClient,
        { results: {}, sentAt: sent!.sentAt, config: sent!.config },
        createElement(Texts, { limit: 2 }),
      ),
    );
    expect(again.container.textContent).toBe('t1 t2');
    expect(requests).toEqual([]);
    // What nothing sent is requested as usual.
    const other = await render(
      createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(
          HydrateClient,
          { results: {}, sentAt: sent!.sentAt, config: sent!.config },
          createElement(Texts, { limit: 4 }),
        ),
      ),
    );
    await steady(() => {
      expect(other.container.textContent).toBe('t1 t2 t3 t4');
      expect(requests).toEqual(['queries_todosQuery']);
    });
    act(() => {
      root.unmount();
      again.root.unmount();
      other.root.unmount();
    });
  });

  it("renders a feed definition's first page <Hydrate> sent without a request, and loadMore() asks for the next", async () => {
    expect(sentFeed).toBeDefined();
    let feed: import('../src/index.ts').Pages<Todo[]> | undefined;
    function List() {
      feed = bindings.startPages(list, 2) as import('../src/index.ts').Pages<Todo[]>;
      return feed.pages.map(texts).join(' / ');
    }
    requests.length = 0;
    const { container, root } = await render(
      createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(
          HydrateClient,
          { results: sentFeed!.results, sentAt: sentFeed!.sentAt, config: sentFeed!.config },
          createElement(List),
        ),
      ),
    );
    expect(container.textContent).toBe('t1 t2');
    expect(requests).toEqual([]);
    await act(async () => void feed!.loadMore());
    await steady(() => {
      expect(container.textContent).toBe('t1 t2 / t3 t4');
      expect(requests).toEqual(['feeds_listPagesQuery']);
    });
    act(() => root.unmount());
  });

  it("renders a { previous } feed definition's page one <Hydrate> sent without a request, and loadPrevious() puts the page before it first", async () => {
    expect(sentTail).toBeDefined();
    let feed: import('../src/index.ts').PreviousPages<Todo[]> | undefined;
    function List() {
      feed = bindings.startPages(tail, 2) as unknown as import('../src/index.ts').PreviousPages<Todo[]>;
      return feed.pages.map(texts).join(' / ');
    }
    requests.length = 0;
    const { container, root } = await render(
      createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(
          HydrateClient,
          { results: sentTail!.results, sentAt: sentTail!.sentAt, config: sentTail!.config },
          createElement(List),
        ),
      ),
    );
    expect(container.textContent).toBe('t2 t1');
    expect(feed!.hasPrevious).toBe(true);
    expect(requests).toEqual([]);
    await act(async () => void feed!.loadPrevious());
    // In list order: the page loaded later is the earlier one, so it comes first.
    await steady(() => {
      expect(container.textContent).toBe('t4 t3 / t2 t1');
      expect(requests).toEqual(['feeds_tailPagesQuery']);
    });
    act(() => root.unmount());
  });

  it('restores what <Hydrate> sent into a mockClient() Provider above it, and asks the fixture for the rest', async () => {
    expect(sent).toBeDefined();
    fixtureAsked.length = 0;
    const sentBefore = requests.length;
    const client = fixtureClient();
    const { container, root } = await render(
      createElement(
        bindings.Provider,
        { value: client },
        createElement(
          React.Suspense,
          { fallback: 'loading' },
          createElement(
            HydrateClient,
            { results: { [keyOf(2)]: sent!.results[keyOf(2)]! }, sentAt: sent!.sentAt, config: sent!.config },
            createElement(Texts, { limit: 2 }),
            ' / ',
            createElement(Texts, { limit: 1 }),
          ),
        ),
      ),
    );
    await steady(() => {
      expect(container.textContent).toBe('t1 t2 / t1-fixture');
      expect(fixtureAsked).toEqual([1]);
      expect(requests.length).toBe(sentBefore);
    });
    act(() => root.unmount());
  });

  it('reads results the server streamed in its HTML (client components fetched them there) without asking again', async () => {
    expect(streamed).toBeDefined();
    new Function(streamed!)();
    const config = { url: '/graphql', preferGetMethod: false as const };
    const before = requests.length;
    const { container, root } = await render(
      createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(HydrateClient, { results: {}, sentAt: Date.now(), config }, createElement(Texts, { limit: 1 })),
      ),
    );
    expect(container.textContent).toBe('t1');
    expect(requests.length).toBe(before);
    act(() => root.unmount());
  });

  it.each(['network-only', 'cache-and-network'] as const)(
    'renders what was sent first under %s, then follows the policy',
    async (requestPolicy) => {
      const config = { url: `http://localhost/${requestPolicy}`, preferGetMethod: false as const, requestPolicy };
      const before = requests.length;
      // Two queries: each one's first render uses what was sent.
      const sentNow = payload({ [keyOf(2)]: todosOf('t1', 't2'), [keyOf(3)]: todosOf('t1', 't2', 't3') }, config);
      const children = [createElement(Texts, { key: 2, limit: 2 }), ' | ', createElement(Texts, { key: 3, limit: 3 })];
      const first = await render(
        createElement(React.Suspense, { fallback: 'loading' }, createElement(HydrateClient, { ...sentNow, children })),
      );
      await steady(() => {
        expect(first.container.textContent).toBe('t1 t2 | t1 t2 t3');
        expect(requests.length).toBe(before);
      });
      act(() => first.root.unmount());
      // A later mount follows the policy: it asks the network (twice for network-only's first mount, see "Request policies").
      const second = await render(
        createElement(
          React.Suspense,
          { fallback: 'loading' },
          createElement(HydrateClient, {
            results: {},
            sentAt: Date.now(),
            config,
            children: createElement(Texts, { limit: 2 }),
          }),
        ),
      );
      await steady(() => {
        expect(requests.slice(before).length).toBeGreaterThan(0);
        expect(new Set(requests.slice(before))).toEqual(new Set(['queries_todosQuery']));
      });
      act(() => second.root.unmount());
    },
  );

  it.each(['network-only', 'cache-and-network'] as const)(
    'hydrating server HTML under %s: a reader in a Suspense boundary React hydrates after the rest committed reads what was sent too',
    async (requestPolicy) => {
      const config = { url: `http://localhost/late-${requestPolicy}`, preferGetMethod: false as const, requestPolicy };
      const before = requests.length;
      // A boundary whose component loads after the page committed: React hydrates it then.
      let loaded!: () => void;
      const Late = React.lazy(
        () => new Promise<{ default: typeof Texts }>((resolve) => (loaded = () => resolve({ default: Texts }))),
      );
      const tree = createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(HydrateClient, {
          ...payload({ [keyOf(2)]: todosOf('t1', 't2') }, config),
          children: [
            createElement(Texts, { key: 'first', limit: 2 }),
            ' | ',
            createElement(React.Suspense, { key: 'late', fallback: 'later' }, createElement(Late, { limit: 2 })),
          ],
        }),
      );
      // The server's HTML for it (the same text, rendered by React's server renderer).
      const { renderToString } = await import('react-dom/server');
      const container = document.createElement('div');
      container.innerHTML = renderToString(
        createElement(React.Suspense, null, ['t1 t2', ' | ', createElement(React.Suspense, { key: 'late' }, 't1 t2')]),
      );
      let root!: import('react-dom/client').Root;
      await act(async () => void (root = ReactDOM.hydrateRoot(container as unknown as Element, tree as never)));
      expect(container.textContent).toBe('t1 t2 | t1 t2');
      await act(async () => loaded());
      await steady(() => {
        expect(container.textContent).toBe('t1 t2 | t1 t2');
        expect(requests.slice(before)).toEqual([]);
      });
      act(() => root.unmount());
    },
  );

  it('a newer payload (router.refresh(), a navigation) updates what components show, without a request; an older one does not', async () => {
    const config = { url: 'http://localhost/refresh', preferGetMethod: false as const };
    const before = requests.length;
    const tree = (sentNow: HydrationPayload) =>
      createElement(
        React.Suspense,
        { fallback: 'loading' },
        createElement(HydrateClient, { ...sentNow, children: createElement(Texts, { limit: 2 }) }),
      );
    const { container, root } = await render(tree(payload({ [keyOf(2)]: todosOf('t1', 't2') }, config)));
    expect(container.textContent).toBe('t1 t2');
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The server renders the page again: its <Hydrate> sends what it fetched now.
    await act(async () => root.render(tree(payload({ [keyOf(2)]: todosOf('t1', 'fresh') }, config))));
    expect(container.textContent).toBe('t1 fresh');
    // One fetched before the tab got that one (a slow response of an earlier navigation) changes nothing.
    await act(async () => root.render(tree(payload({ [keyOf(2)]: todosOf('t1', 'old') }, config, 1_000))));
    expect(container.textContent).toBe('t1 fresh');
    // A server action's result the tab accepted while a payload fetched before it was on its way: what the
    // action changed stays (it answers a request from before), the rest of the payload is newer and shows.
    const onItsWay = payload({ [keyOf(2)]: todosOf('t1', 'newer') }, config);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await act(async () => connect(tabClient(config)).accept({ __typename: 'Todo', id: 't1', text: 'accepted' }));
    expect(container.textContent).toBe('accepted fresh');
    await act(async () => root.render(tree(onItsWay)));
    expect(container.textContent).toBe('accepted newer');
    expect(requests.length).toBe(before);
    act(() => root.unmount());
  });

  it('accept(result) patches what is on screen with a mutation result the client did not send', async () => {
    const client = server.client();
    const { container, root } = await render(
      createElement(
        bindings.Provider,
        { value: client },
        createElement(React.Suspense, { fallback: 'loading' }, createElement(Texts, { limit: 2 })),
      ),
    );
    await steady(() => expect(container.textContent).toBe('t1 t2'));
    // What a server action returned (a mutation's result, serialized on its way).
    await act(async () => connect(client).accept({ __typename: 'Todo', id: 't2', text: 'renamed' }));
    expect(container.textContent).toBe('t1 renamed');
    // A type the config's keys says has none is found by no key: what it holds patches nothing.
    await act(async () =>
      connect(client).accept({ __typename: 'Todo', id: 't1', text: 'unkeyed' }, { keys: { Todo: null } }),
    );
    expect(container.textContent).toBe('t1 renamed');
    act(() => root.unmount());
  });

  it("crosses React's Flight protocol: snapshot props as the plain fields, <Hydrate>'s results restored before the client renders", async () => {
    // The server half runs in a process of its own with the react-server condition, as Next runs it.
    const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
    const payload = execFileSync(
      process.execPath,
      ['--conditions', 'react-server', '--import', at('./flight/register.mjs'), at('./flight/server.mjs')],
      {
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'development' },
      },
    );
    // The development guard's proxy crossed as the fields it wraps.
    expect(payload).toContain(
      '{"todo":{"__typename":"Todo","id":"t1","text":"t1","author":{"__typename":"User","id":"u1","name":"Ada"}}}',
    );
    const modules: Record<string, unknown> = {
      [pathToFileURL(at('../dist/hydrate-client.js')).href]: await import('../src/hydrate-client.ts'),
      [pathToFileURL(at('./flight/Status.mjs')).href]: await import('./flight/Status.mjs' as string),
      [pathToFileURL(at('./flight/Count.mjs')).href]: await import('./flight/Count.mjs' as string),
    };
    Object.assign(globalThis, {
      __webpack_require__: (id: string) => modules[id],
      __webpack_chunk_load__: () => Promise.resolve(),
    });
    const { createFromNodeStream } = (await import('react-server-dom-webpack/client.node' as string)) as {
      createFromNodeStream(stream: Readable, manifest: object): Promise<unknown>;
    };
    const moduleMap = new Proxy(
      {},
      { get: (_, id) => new Proxy({}, { get: (_, name) => ({ id, chunks: [], name }) }) },
    );
    const tree = await createFromNodeStream(Readable.from([payload]), {
      moduleMap,
      serverModuleMap: null,
      moduleLoading: null,
    });
    const before = requests.length;
    const { container, root } = await render(createElement(React.Suspense, { fallback: 'loading' }, tree as never));
    expect(container.textContent).toBe('t1 by Ada: t1 / t1 t2');
    expect(requests.length).toBe(before);
    act(() => root.unmount());
    // The snapshot is wrapped again where the client component reads it: a field it does not select throws.
    const { Status } = modules[pathToFileURL(at('./flight/Status.mjs')).href] as { Status: (props: object) => unknown };
    const [snapshot] = (tree as { props: { children: { props: { todo: object } }[] } }).props.children;
    const todo = snapshot!.props.todo as { author: object };
    expect(Object.isFrozen(todo)).toBe(false);
    expect(() => Status({ todo, read: 'done' })).toThrow(/"done" was read from the data of Status_todo/);
    expect(() => (guardSnapshot(todo, 'Status_todo').author as Record<string, unknown>).avatar).toThrow(/"avatar"/);
  });

  it("lets React's development probes through: lists, nested lists, unions, null and a Date cross Flight as plain data", async () => {
    const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
    // React's development builds read `_debugInfo` of every list they serialize: a guard that throws on it fails the page.
    const payload = execFileSync(
      process.execPath,
      ['--conditions', 'react-server', '--import', at('./flight/register.mjs'), at('./flight/server-shapes.mjs')],
      {
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'development' },
      },
    );
    expect(payload).toContain(
      '{"todo":{"__typename":"Todo","id":"t1","text":"t1"},"todos":[{"__typename":"Todo","id":"t1","text":"t1"},{"__typename":"Todo","id":"t2","text":"t2"}],' +
        '"grid":[[{"__typename":"Todo","id":"t1"}],[],[{"__typename":"Todo","id":"t2"},{"__typename":"Todo","id":"t3"}]],' +
        '"search":[{"__typename":"Todo","id":"t1","text":"t1"},{"__typename":"User","id":"u1","name":"Ada"}],"missing":null,"due":"$D2025-03-26T17:00:00.000Z"',
    );
    const modules: Record<string, unknown> = {
      [pathToFileURL(at('./flight/Shapes.mjs')).href]: await import('./flight/Shapes.mjs' as string),
    };
    Object.assign(globalThis, {
      __webpack_require__: (id: string) => modules[id],
      __webpack_chunk_load__: () => Promise.resolve(),
    });
    const { createFromNodeStream } = (await import('react-server-dom-webpack/client.node' as string)) as {
      createFromNodeStream(stream: Readable, manifest: object): Promise<unknown>;
    };
    const moduleMap = new Proxy(
      {},
      { get: (_, id) => new Proxy({}, { get: (_, name) => ({ id, chunks: [], name }) }) },
    );
    const tree = await createFromNodeStream(Readable.from([payload]), {
      moduleMap,
      serverModuleMap: null,
      moduleLoading: null,
    });
    const { container, root } = await render(tree);
    expect(container.textContent).toBe('t1 | t1,t2 | 1,0,2 | t1:t1,u1:Ada | null | 2025-03-26T17:00:00.000Z | 2');
    act(() => root.unmount());
  });

  describe('under a urql Provider whose client changes (signing out, another account)', () => {
    const viewer: CompiledDefinition = {
      arity: 0,
      artifact: {
        kind: 'query',
        name: 'HydrateSwitchViewerQuery',
        id: 'hydrate-switch-viewer',
        document: 'query HydrateSwitchViewerQuery { viewer { __typename id name } }',
        typenames: ['User'],
      },
      variables: () => [{}, undefined],
      read: (data) => (data as { viewer: { name: string } }).viewer.name,
    };
    const viewerKey = String(createRequest(toDocument(viewer.artifact), {}).key);
    const config = { url: 'http://localhost/graphql' };
    function Viewer() {
      return bindings.startQuery(viewer) as string;
    }
    const caches = [
      ['document cache', async () => (await import('@urql/core')).cacheExchange],
      ['Graphcache', async () => (await import('../src/graphcache.ts')).normalizedCache()],
    ] as const;
    /** A client of one account: the server answers with its name, and each request is counted under it. */
    const account = async (name: string, cache: () => Promise<import('@urql/core').Exchange>, requests: string[]) => {
      const { fetchExchange } = await import('@urql/core');
      return connect({
        ...config,
        exchanges: [await cache(), fetchExchange],
        fetch: async () => {
          requests.push(name);
          return Response.json({ data: { viewer: { __typename: 'User', id: name, name } } });
        },
      }).client;
    };
    const sentFor = (name: string): HydrationPayload =>
      payload({ [viewerKey]: { viewer: { __typename: 'User', id: name, name } } }, config);
    const boundary = (client: unknown, results: HydrationPayload, children: unknown) =>
      createElement(
        React.StrictMode,
        null,
        createElement(
          bindings.Provider,
          { value: client as never },
          createElement(HydrateClient, {
            ...results,
            children: createElement(React.Suspense, { fallback: 'loading' }, children as never),
          }),
        ),
      );

    it.each(caches)('everything under it follows the new client, and back (%s)', async (_name, cache) => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      const empty: HydrationPayload = { results: {}, sentAt: Date.now(), config };
      const { container, root } = await render(boundary(alice, empty, createElement(Viewer)));
      await steady(() => expect(container.textContent).toBe('Alice'));
      await act(async () => root.render(boundary(bob, empty, createElement(Viewer)) as never));
      await steady(() => {
        expect(container.textContent).toBe('Bob');
        expect(requests).toEqual(['Alice', 'Bob']);
      });
      // Back to the first client: what it has is in its cache, and Bob's client gets nothing more.
      await act(async () => root.render(boundary(alice, empty, createElement(Viewer)) as never));
      await steady(() => {
        expect(container.textContent).toBe('Alice');
        expect(requests).toEqual(['Alice', 'Bob']);
      });
      act(() => root.unmount());
    });

    it.each(caches)(
      'what was restored for the first client is not shown with the new one, nor is a payload that first arrives after the switch (%s)',
      async (_name, cache) => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const forAlice = sentFor('Alice (server)');
        const { container, root } = await render(boundary(alice, forAlice, createElement(Viewer)));
        expect(container.textContent).toBe('Alice (server)');
        // The Provider switches while the page still has the payload it rendered for Alice.
        await act(async () => root.render(boundary(bob, forAlice, createElement(Viewer)) as never));
        await steady(() => {
          expect(container.textContent).toBe('Bob');
          expect(requests).toEqual(['Bob']);
        });
        // A payload that first arrives now: nothing shows it was rendered for Bob (it may be a
        // navigation Alice started), so Bob's client keeps its own answer. With connect({ session })
        // on both sides it would be restored (see hydrate-late.test.ts).
        await new Promise((resolve) => setTimeout(resolve, 5));
        await act(async () => root.render(boundary(bob, sentFor('Bob (server)'), createElement(Viewer)) as never));
        await steady(() => expect(container.textContent).toBe('Bob'));
        // Back to Alice: her client has what was restored for her.
        await act(async () => root.render(boundary(alice, forAlice, createElement(Viewer)) as never));
        await steady(() => {
          expect(container.textContent).toBe('Alice (server)');
          expect(requests).toEqual(['Bob']);
        });
        act(() => root.unmount());
      },
    );

    it.each(caches)('two boundaries under one Provider both follow it (%s)', async (_name, cache) => {
      const requests: string[] = [];
      const alice = await account('Alice', cache, requests);
      const bob = await account('Bob', cache, requests);
      // The page keeps the payloads it rendered: the same objects in every render.
      const forAlice = sentFor('Alice (server)');
      const tree = (client: unknown) =>
        createElement(
          React.StrictMode,
          null,
          createElement(
            bindings.Provider,
            { value: client as never },
            createElement(HydrateClient, {
              ...forAlice,
              children: createElement(React.Suspense, { fallback: 'loading' }, createElement(Viewer)),
            }),
            ' / ',
            createElement(HydrateClient, {
              results: {},
              sentAt: Date.now(),
              config,
              children: createElement(React.Suspense, { fallback: 'loading' }, createElement(Viewer)),
            }),
          ),
        );
      const { container, root } = await render(tree(alice));
      await steady(() => expect(container.textContent).toBe('Alice (server) / Alice (server)'));
      await act(async () => root.render(tree(bob) as never));
      await steady(() => {
        expect(container.textContent).toBe('Bob / Bob');
        expect(requests).toEqual(['Bob']);
      });
      act(() => root.unmount());
    });

    // The guide's App: the page under the session's client, or nothing while signed out. The
    // app keeps the page's element (and the payload the server sent with it) across renders.
    const signedIn = (client: unknown, page: unknown) =>
      createElement(
        React.StrictMode,
        null,
        client
          ? createElement(bindings.Provider, { value: client as never }, page)
          : createElement('p', null, 'Signed out'),
      );
    const pageOf = (results: HydrationPayload) =>
      createElement(HydrateClient, {
        ...results,
        children: createElement(React.Suspense, { fallback: 'loading' }, createElement(Viewer)),
      });

    it.each(caches)(
      'the page mounts again after a sign-out and another sign-in: what was sent for the first account is not restored into the next (%s)',
      async (_name, cache) => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const page = pageOf(sentFor('Alice (server)'));
        const { container, root } = await render(signedIn(alice, page));
        expect(container.textContent).toBe('Alice (server)');
        await act(async () => root.render(signedIn(null, page) as never));
        expect(container.textContent).toBe('Signed out');
        await act(async () => root.render(signedIn(bob, page) as never));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob'] }),
        );
        // Alice again, the same page: her client has what was restored for her.
        await act(async () => root.render(signedIn(alice, page) as never));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({ shown: 'Alice (server)', requests: ['Bob'] }),
        );
        act(() => root.unmount());
      },
    );

    it.each(caches)(
      'a Provider keyed by the account (everything below mounts again at a switch) (%s)',
      async (_name, cache) => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        const page = pageOf(sentFor('Alice (server)'));
        const keyed = (name: string, client: unknown) =>
          createElement(
            React.StrictMode,
            null,
            createElement(bindings.Provider, { key: name, value: client as never }, page),
          );
        const { container, root } = await render(keyed('alice', alice));
        expect(container.textContent).toBe('Alice (server)');
        await act(async () => root.render(keyed('bob', bob) as never));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob'] }),
        );
        act(() => root.unmount());
      },
    );

    it.each(caches)(
      'a reader that mounts after the switch does not take what the HTML pass streamed for the first account (%s)',
      async (_name, cache) => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const bob = await account('Bob', cache, requests);
        // What the server's inserted script does in the browser (see `streamedScript`): the HTML pass fetched the viewer as Alice.
        const now = Date.now();
        const request = { id: `request-for-alice-${_name}`, startedAt: now - 5 };
        ((globalThis as Record<symbol, unknown[] | undefined>)[Symbol.for('tactiql.streamed')] ??= []).push({
          tab: tabId(config),
          sentAt: now,
          request,
          arrived: now,
          results: {
            [viewerKey]: {
              data: JSON.stringify({ viewer: { __typename: 'User', id: 'Alice', name: 'Alice (server)' } }),
              at: now - 1,
            },
          },
        });
        const empty: HydrationPayload = { results: {}, sentAt: now, request, config };
        const tree = (client: unknown, open: boolean) =>
          createElement(
            React.StrictMode,
            null,
            createElement(
              bindings.Provider,
              { value: client as never },
              createElement(HydrateClient, {
                ...empty,
                children: open
                  ? createElement(React.Suspense, { fallback: 'loading' }, createElement(Viewer))
                  : 'closed',
              }),
            ),
          );
        const { container, root } = await render(tree(alice, false));
        expect(container.textContent).toBe('closed');
        // Another account under the same mounted boundary; then the reader opens (a tab, a dialog).
        await act(async () => root.render(tree(bob, false) as never));
        await act(async () => root.render(tree(bob, true) as never));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({ shown: 'Bob', requests: ['Bob'] }),
        );
        // Back to Alice: what was streamed is hers.
        await act(async () => root.render(tree(alice, true) as never));
        await steady(() =>
          expect({ shown: container.textContent, requests }).toEqual({ shown: 'Alice (server)', requests: ['Bob'] }),
        );
        act(() => root.unmount());
      },
    );

    it.each(caches)(
      'a new payload for the same client (a navigation) is restored and shown without a request (%s)',
      async (_name, cache) => {
        const requests: string[] = [];
        const alice = await account('Alice', cache, requests);
        const { container, root } = await render(boundary(alice, sentFor('Alice (server)'), createElement(Viewer)));
        expect(container.textContent).toBe('Alice (server)');
        await new Promise((resolve) => setTimeout(resolve, 5));
        await act(async () => root.render(boundary(alice, sentFor('Alice (renamed)'), createElement(Viewer)) as never));
        await steady(() => {
          expect(container.textContent).toBe('Alice (renamed)');
          expect(requests).toEqual([]);
        });
        act(() => root.unmount());
      },
    );
  });

  describe('payloads that arrive late (a slow stream)', () => {
    type User = { __typename: 'User'; id: string; name: string };
    const user = (name: string, id = '1'): User => ({ __typename: 'User', id, name });
    const viewer: CompiledDefinition = {
      arity: 0,
      artifact: {
        kind: 'query',
        name: 'HydrateLateViewerQuery',
        id: 'hydrate-late-viewer',
        document: 'query HydrateLateViewerQuery { viewer { __typename id name } }',
        typenames: ['User'],
      },
      variables: () => [{}, undefined],
      read: (data) => (data as { viewer: User }).viewer.name,
    };
    /** Another query, of another user: nothing in the browser asks for it before the late chunk. */
    const other: CompiledDefinition = {
      arity: 0,
      artifact: {
        kind: 'query',
        name: 'HydrateLateOtherQuery',
        id: 'hydrate-late-other',
        document: 'query HydrateLateOtherQuery { someone { __typename id name } }',
        typenames: ['User'],
      },
      variables: () => [{}, undefined],
      read: (data) => (data as { someone: User }).someone.name,
    };
    const keyOfDefinition = (definition: CompiledDefinition) =>
      String(createRequest(toDocument(definition.artifact), {}).key);
    const rename: OperationArtifact = {
      kind: 'mutation',
      name: 'HydrateLateRenameMutation',
      id: 'hydrate-late-rename',
      document:
        'mutation HydrateLateRenameMutation($name: String!) { renameViewer(name: $name) { __typename id name } }',
      typenames: ['User'],
      entities: { User: { keys: ['id'], fields: ['name'] } },
      optimistic: { keys: { User: ['id'] } },
    };
    const config = { url: 'http://localhost/graphql' };
    const caches = [
      ['document cache', async () => (await import('@urql/core')).cacheExchange],
      ['Graphcache', async () => (await import('../src/graphcache.ts')).normalizedCache()],
    ] as const;

    /** A server with one viewer, whose mutation answers may be held; the browser's client in a Provider, as a client layout makes it. */
    const setup = async (cache: () => Promise<import('@urql/core').Exchange>) => {
      const { fetchExchange } = await import('@urql/core');
      const state = { saved: 'original', requests: [] as string[], hold: undefined as Promise<void> | undefined };
      const api = connect({
        ...config,
        preferGetMethod: false,
        exchanges: [await cache(), fetchExchange],
        fetch: async (_url, init) => {
          const { operationName, variables } = JSON.parse(String(init?.body)) as {
            operationName: string;
            variables: { name?: string };
          };
          state.requests.push(operationName);
          if (operationName === rename.name) {
            state.saved = variables.name!;
            await state.hold;
            return Response.json({ data: { renameViewer: user(state.saved) } });
          }
          return Response.json({ data: { viewer: user(state.saved) } });
        },
      });
      return { api, state };
    };
    /** One request of the server: what its chunks send, each fetched when it is made. */
    const stream = () => {
      const request = { id: `request-${Math.random()}`, startedAt: Date.now() };
      return (results: [CompiledDefinition, string][]): HydrationPayload => {
        const now = Date.now();
        const data = (definition: CompiledDefinition, name: string) =>
          definition === other ? { someone: user(name, '2') } : { viewer: user(name) };
        return {
          config,
          sentAt: now,
          request,
          results: Object.fromEntries(
            results.map(([definition, name]) => [
              keyOfDefinition(definition),
              { at: now, data: JSON.stringify(data(definition, name)) },
            ]),
          ),
        };
      };
    };
    function Name({ definition }: { definition: CompiledDefinition }) {
      return bindings.startQuery(definition) as string;
    }
    const page = (client: unknown, chunks: [HydrationPayload, unknown][]) =>
      createElement(
        React.StrictMode,
        null,
        createElement(
          bindings.Provider,
          { value: client as never },
          ...chunks.map(([chunk, children], index) =>
            createElement(HydrateClient, {
              key: index,
              ...chunk,
              children: createElement(React.Suspense, { fallback: 'loading' }, children as never),
            }),
          ),
        ),
      );
    const viewerName = (key: string) => createElement(Name, { key, definition: viewer });

    it.each(caches)(
      'a chunk fetched before a mutation and a refetch, delivered after them, does not put the old value back (%s)',
      async (_name, cache) => {
        const { api, state } = await setup(cache);
        const chunk = stream();
        const first = chunk([[viewer, 'original']]);
        const { container, root } = await render(page(api.client, [[first, viewerName('a')]]));
        expect(container.textContent).toBe('original');
        // The server sends the rest of the page now; it reaches the browser late.
        const held = chunk([[viewer, 'original']]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        await act(
          async () => void (await api.mutation(rename, 'renameViewer', { name: 'updated' }, { refetch: false })),
        );
        await act(async () => connect(api.client).fetch(viewer));
        await steady(() => expect(container.textContent).toBe('updated'));
        await new Promise((resolve) => setTimeout(resolve, 5));
        const before = state.requests.length;
        await act(async () =>
          root.render(
            page(api.client, [
              [first, viewerName('a')],
              [held, viewerName('b')],
            ]) as never,
          ),
        );
        await steady(() => {
          expect(container.textContent).toBe('updatedupdated');
          expect(state.requests.length).toBe(before);
        });
        act(() => root.unmount());
      },
    );

    it.each(caches)(
      'a chunk delivered while a mutation runs and after it settled, with no refetch: the optimistic value, then the result, stay (%s)',
      async (_name, cache) => {
        const { api, state } = await setup(cache);
        const chunk = stream();
        const first = chunk([[viewer, 'original']]);
        const { container, root } = await render(page(api.client, [[first, viewerName('a')]]));
        expect(container.textContent).toBe('original');
        const during = chunk([[viewer, 'original']]);
        const after = chunk([[viewer, 'original']]);
        let release!: () => void;
        state.hold = new Promise((resolve) => (release = resolve));
        let done!: Promise<unknown>;
        await act(
          async () =>
            void (done = api.mutation(
              rename,
              'renameViewer',
              { name: 'saved' },
              { optimistic: { __typename: 'User', id: '1', name: 'optimistic' }, refetch: false },
            )),
        );
        expect(container.textContent).toBe('optimistic');
        await act(async () =>
          root.render(
            page(api.client, [
              [first, viewerName('a')],
              [during, viewerName('b')],
            ]) as never,
          ),
        );
        await steady(() => expect(container.textContent).toBe('optimisticoptimistic'));
        release();
        await act(async () => void (await done));
        await steady(() => expect(container.textContent).toBe('savedsaved'));
        await act(async () =>
          root.render(
            page(api.client, [
              [first, viewerName('a')],
              [during, viewerName('b')],
              [after, viewerName('c')],
            ]) as never,
          ),
        );
        await steady(() => expect(container.textContent).toBe('savedsavedsaved'));
        act(() => root.unmount());
      },
    );

    it.each(caches)(
      'a late chunk is used for a query nothing in the browser asked for yet, not for one the browser fetched since the page began (%s)',
      async (_name, cache) => {
        const { api, state } = await setup(cache);
        const chunk = stream();
        const first = chunk([[viewer, 'original']]);
        const { container, root } = await render(page(api.client, [[first, viewerName('a')]]));
        const late = chunk([
          [viewer, 'original'],
          [other, 'from the server'],
        ]);
        state.saved = 'refetched';
        await new Promise((resolve) => setTimeout(resolve, 5));
        await act(async () => connect(api.client).fetch(viewer));
        await steady(() => expect(container.textContent).toBe('refetched'));
        const before = state.requests.length;
        await act(async () =>
          root.render(
            page(api.client, [
              [first, viewerName('a')],
              [late, [viewerName('b'), ' / ', createElement(Name, { key: 'other', definition: other })]],
            ]) as never,
          ),
        );
        await steady(() => {
          expect(container.textContent).toBe('refetchedrefetched / from the server');
          expect(state.requests.length).toBe(before);
        });
        act(() => root.unmount());
      },
    );

    it.each([
      ['in order', false],
      ['out of order', true],
    ] as const)(
      'two chunks of one stream delivered %s: the result the server fetched later wins',
      async (_order, reversed) => {
        const { api, state } = await setup(caches[0][1]);
        const chunk = stream();
        const earlier = chunk([[viewer, 'fetched first']]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        const later = chunk([[viewer, 'fetched again']]);
        const [one, two] = reversed ? [later, earlier] : [earlier, later];
        const { container, root } = await render(page(api.client, [[one, viewerName('a')]]));
        await act(async () =>
          root.render(
            page(api.client, [
              [one, viewerName('a')],
              [two, viewerName('b')],
            ]) as never,
          ),
        );
        await steady(() => {
          expect(container.textContent).toBe('fetched againfetched again');
          expect(state.requests).toEqual([]);
        });
        act(() => root.unmount());
      },
    );

    it.each(caches)(
      'api.accept(result) by hand while a chunk is on its way: the accepted value stays (%s)',
      async (_name, cache) => {
        const { api, state } = await setup(cache);
        const chunk = stream();
        const first = chunk([[viewer, 'original']]);
        const { container, root } = await render(page(api.client, [[first, viewerName('a')]]));
        const held = chunk([[viewer, 'original']]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        // A server action renamed the viewer; the component that called it hands its result over.
        state.saved = 'accepted';
        await act(async () => api.accept(user('accepted')));
        expect(container.textContent).toBe('accepted');
        await act(async () =>
          root.render(
            page(api.client, [
              [first, viewerName('a')],
              [held, viewerName('b')],
            ]) as never,
          ),
        );
        await steady(() => expect(container.textContent).toBe('acceptedaccepted'));
        act(() => root.unmount());
      },
    );

    it("results a server streamed in its HTML count as fetched when the page's request started", async () => {
      const streamConfig = { url: 'http://localhost/late-stream', preferGetMethod: false as const };
      const request = { id: `request-${Math.random()}`, startedAt: Date.now() };
      // The page begins to arrive: its first chunk, then the browser fetches the query itself.
      const { container, root } = await render(
        createElement(
          React.Suspense,
          { fallback: 'loading' },
          createElement(
            HydrateClient,
            { results: {}, sentAt: Date.now(), request, config: streamConfig },
            createElement(Texts, { limit: 2 }),
          ),
        ),
      );
      await steady(() => expect(container.textContent).toBe('t1 t2'), 30);
      // A script of the same request's HTML, sent before the browser's answer, arrives after it.
      const sentAt = Date.now();
      const list = ((globalThis as Record<symbol, unknown[]>)[Symbol.for('tactiql.streamed')] ??= []);
      list.push({
        tab: JSON.stringify(streamConfig),
        sentAt,
        arrived: Date.now() + 5,
        request,
        results: { [keyOf(2)]: { at: sentAt, data: JSON.stringify(todosOf('old', 'old')) } },
      });
      // The next request of the query: the browser's answer is newer than the script's result.
      let fetched: unknown;
      await act(async () => void (fetched = await connect(tabClient(streamConfig)).fetch(todos, 2)));
      expect(texts(fetched)).toBe('t1 t2');
      await steady(() => expect(container.textContent).toBe('t1 t2'), 30);
      act(() => root.unmount());
    });
  });

  it('renders a guarded list as children (react-dom reads `_debugInfo` of lists in development)', async () => {
    const tags = guardSnapshot(['a', 'b'], 'Tags_todo');
    const { container, root } = await render(createElement('p', null, tags as never));
    expect(container.textContent).toBe('ab');
    act(() => root.unmount());
  });
});
