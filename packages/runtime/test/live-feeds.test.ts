/**
 * Live feeds: `api.live(feedDefinition, arg)` compiled by the tactiql compiler on both
 * backends and run on this runtime against an in-process GraphQL server, with urql's
 * document cache and with Graphcache, as a development build (the development check and
 * guard on) and as a production build. The pages are signals read in effects and in Preact
 * components; the chain of pages is the one `startPages()` runs.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import {
  Compiler,
  resolveConfig,
  SchemaModel,
  schemaTable,
  type BackendName,
  type Diagnostic,
} from '../../compiler/src/index.ts';
import { fixtureTsconfig } from './compiled-project.ts';
import { setRuntimeGuard } from '../src/index.ts';
import { mockClientOf, mockLive, type SchemaTable } from '../src/testing.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { effect } = await import('@preact/signals-core');
// Preact components that read a signal's value render again when it changes.
await import('@preact/signals');
const { h, render } = await import('preact');
const { act } = await import('preact/test-utils');
const { errorsOf, isStale, refetch } = await import('../src/signals.ts');

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `live-feeds-${process.pid}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const SDL = `
enum Status { OPEN DONE }
type Query { todoPages(first: Int!, after: String, status: Status): TodoConnection! }
type Todo { id: ID! text: String! done: Boolean! status: Status! }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Mutation { addTodo(text: String!): Todo! removeTodo(id: ID!): Todo }
`;
const schema = buildSchema(SDL);

/** The project's client: urql over the server below, with the cache exchange the test sets. */
const CLIENT = `import { Client, cacheExchange, fetchExchange, type Exchange } from '@urql/core';
const g = globalThis as unknown as { __tactiqlExchange?: Exchange; __tactiqlFetch: typeof fetch };
export const client = new Client({
  url: 'http://localhost/graphql',
  exchanges: [g.__tactiqlExchange ?? cacheExchange, fetchExchange],
  preferGetMethod: false,
  fetch: (...args) => g.__tactiqlFetch(...args),
});
`;

const FILES: Record<string, string> = {
  'client.ts': CLIENT,
  'queries.ts': `import { signal } from '@preact/signals';
import { client } from './client';
import { connect, definePages, type Status } from './graphql';

export const api = connect(client);

const SIZE = 2;

export const todoFeed = definePages(
  (query, after: string | null = null, filter: { status: Status | null } = { status: null }) =>
    query.todoPages({ first: SIZE, after, status: filter.status }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);

export const filter = signal<{ status: Status | null }>({ status: 'OPEN' });
export const feed = api.live(todoFeed, filter);
export const kept = api.live(todoFeed, filter, { keepPrevious: true });
`,
  // A test's mockLive() of the feed, as print --fixture writes it: it reads nothing of the feed.
  'mocked.ts': `import { mock, mockLive } from '@tactiql/runtime/testing';
import type { TodoConnection } from './graphql';
import { feed } from './queries';

export function mocked() {
  return mockLive(feed, mock<TodoConnection[]>([{ edges: [], pageInfo: { hasNextPage: false, endCursor: null } }]));
}
`,
  // A reader in another module: each item's text and done.
  'view.ts': `import { feed } from './queries';

export function texts() {
  return feed.pages.value.flatMap((page) => page.edges).map((edge) => \`\${edge.node.text}\${edge.node.done ? '+' : ''}\`);
}
`,
  // A component that reads the pages and loads more.
  'List.tsx': `import { feed } from './queries';
import { Row } from './Row';

export function List() {
  return (
    <ul>
      {feed.pages.value.flatMap((page) => page.edges).map((edge) => <Row key={edge.node.id} todo={edge.node} />)}
      {feed.hasMore.value && <button id="more" onClick={() => void feed.loadMore()}>more</button>}
    </ul>
  );
}
`,
  'Row.tsx': `import type { Todo } from './graphql';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
`,
  // Optimistic edits of the live feed.
  'edit.ts': `import { temporaryId } from './graphql';
import { api, feed } from './queries';

export function add(text: string) {
  return api.mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false } } });
}
export function removeFirst() {
  const todo = feed.pages.value[0]!.edges[0]!.node;
  return api.mutation.removeTodo({ id: todo.id }, { remove: { from: feed, value: todo } });
}
`,
  // Mistakes, each reported: the argument read once, a live feed made in a function, one handed on.
  'errors.ts': `import { computed } from '@preact/signals';
import { api, filter, todoFeed } from './queries';

export const once = api.live(todoFeed, filter.value);
export function make() {
  return api.live(todoFeed, filter);
}
export const handed = api.live(todoFeed, filter);
export const list = [handed];
export const count = computed(() => handed.pages.value.length);
`,
  'kept.ts': `import { kept } from './queries';

export function ids() {
  return kept.pages.value.flatMap((page) => page.edges.map((edge) => edge.node.id));
}
`,
};

interface Todo {
  id: string;
  text: string;
  done: boolean;
  status: 'OPEN' | 'DONE';
}

/** Seven todos, `todoPages` by cursor; it can hold or fail requests, and records them. */
function server() {
  const todos: Todo[] = Array.from({ length: 7 }, (_, index) => ({
    id: `t${index + 1}`,
    text: `t${index + 1}`,
    done: index % 3 === 0,
    status: index % 2 ? 'DONE' : 'OPEN',
  }));
  const sent: { operation: string; after?: string | null; status?: string | null }[] = [];
  const control = { fail: false, offline: false, hold: undefined as Promise<void> | undefined };
  let ids = todos.length;
  const rootValue = {
    todoPages: ({ first, after, status }: { first: number; after?: string | null; status?: string | null }) => {
      const matching = todos.filter((todo) => !status || todo.status === status);
      const start = after ? matching.findIndex((todo) => todo.id === after) + 1 : 0;
      const nodes = matching.slice(start, start + first);
      return {
        edges: nodes.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: start + first < matching.length, endCursor: nodes.at(-1)?.id ?? null },
      };
    },
    addTodo: ({ text }: { text: string }) => {
      const todo: Todo = { id: `t${++ids}`, text, done: false, status: 'OPEN' };
      todos.unshift(todo);
      return todo;
    },
    removeTodo: ({ id }: { id: string }) => {
      const index = todos.findIndex((todo) => todo.id === id);
      return index < 0 ? null : todos.splice(index, 1)[0];
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
    const variables = body.variables ?? {};
    sent.push(
      body.operationName.endsWith('PagesQuery')
        ? {
            operation: body.operationName,
            after: (variables.after as string | null | undefined) ?? null,
            status: (variables.status as string | null | undefined) ?? null,
          }
        : { operation: body.operationName },
    );
    await sleep(5);
    if (control.hold) await control.hold;
    if (control.offline) throw new TypeError('Failed to fetch');
    if (control.fail) return Response.json({ errors: [{ message: 'The server is down' }] });
    return Response.json(await graphql({ schema, source: body.query, variableValues: variables, rootValue }));
  };
  /** The page requests, as `status after`. */
  const pages = () =>
    sent.filter((entry) => entry.after !== undefined).map((entry) => `${entry.status ?? '-'} ${entry.after ?? '-'}`);
  return { fetch, sent, control, pages, todos };
}

interface Built {
  diagnostics: Diagnostic[];
  code: Map<string, string>;
}

async function compile(backend: BackendName, verify: boolean): Promise<Built> {
  const root = join(scratch, `${backend}-${verify ? 'dev' : 'prod'}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig('preact'));
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', file), text);
  const config = resolveConfig({
    root,
    schema: 'schema.graphql',
    backend,
    runtime: '@tactiql/runtime/preact',
    signals: true,
  });
  const compiler = await Compiler.create(config);
  const diagnostics = compiler.check().diagnostics;
  const code = new Map<string, string>();
  for (const file of ['graphql.ts', ...Object.keys(FILES)]) {
    const path = join(root, 'src', file);
    code.set(
      file,
      (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify })?.code) ??
        readFileSync(path, 'utf8'),
    );
  }
  compiler.close();
  return { diagnostics, code };
}

let builds = 0;

/** A new copy of the compiled modules, with a new client on a new server: its live feeds start from nothing. */
async function fresh(built: Built, verify: boolean, exchange?: 'graphcache') {
  const out = join(scratch, `out-${++builds}`);
  mkdirSync(out, { recursive: true });
  for (const [file, text] of built.code) {
    const resolved = text.replace(
      /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
      (_match, quote: string, entry: string | undefined) =>
        `${quote}${join(sources, `${entry ?? 'index'}.ts`)}${quote}`,
    );
    writeFileSync(join(out, file), (file.endsWith('.tsx') ? '/** @jsxImportSource preact */\n' : '') + resolved);
  }
  const api = server();
  const g = globalThis as unknown as { __tactiqlExchange?: unknown; __tactiqlFetch: unknown };
  g.__tactiqlExchange =
    exchange === 'graphcache'
      ? graphcache({ keys: { TodoConnection: () => null, TodoEdge: () => null, PageInfo: () => null } })
      : undefined;
  g.__tactiqlFetch = api.fetch;
  setRuntimeGuard(verify);
  const load = async <T>(entry: string) => (await import(pathToFileURL(join(out, entry)).href)) as T;
  return { ...api, load };
}

interface Signal<T> {
  readonly value: T;
  peek(): T;
}
interface Feed {
  readonly pages: Signal<readonly unknown[]>;
  readonly hasMore: Signal<boolean>;
  readonly loading: Signal<boolean>;
  readonly error: Signal<(Error & { during?: string }) | undefined>;
  loadMore(): Promise<void>;
  retry(): Promise<void>;
  dispose(): void;
}
interface Queries {
  feed: Feed;
  kept: Feed;
  filter: { value: { status: 'OPEN' | 'DONE' | null } };
}

afterAll(() => {
  setRuntimeGuard(true);
  rmSync(scratch, { recursive: true, force: true });
});

describe.each<BackendName>(['typescript', 'tsrs'])('live feeds, compiled (%s)', (backend) => {
  let dev: Built;
  let prod: Built;
  beforeAll(async () => {
    [dev, prod] = [await compile(backend, true), await compile(backend, false)];
  }, compileLimit(60));

  it("reports a live feed's argument read once, one made in a function, and one handed on (TACTIQL1146, 1145, 1148)", () => {
    expect(
      dev.diagnostics
        .filter((diagnostic) => diagnostic.file.endsWith('/errors.ts'))
        .map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`),
    ).toEqual(['4 TACTIQL1146', '6 TACTIQL1145', '9 TACTIQL1148']);
  });

  it("compiles without diagnostics: what every reader reads of the pages is in the definition's operation", () => {
    expect(
      dev.diagnostics
        .filter((diagnostic) => !diagnostic.file.endsWith('/errors.ts'))
        .map(
          (diagnostic) =>
            `${diagnostic.file.split('/').pop()}:${diagnostic.line} ${diagnostic.code} ${diagnostic.message}`,
        ),
    ).toEqual([]);
    const queries = dev.code.get('queries.ts')!;
    // The page function's reads, view.ts's (text, done), List.tsx's (the id, and text through Row's fragment).
    const document = /queries_todoFeedPagesQuery[^"]*/.exec(queries)?.[0] ?? '';
    for (const field of ['endCursor', 'hasNextPage', 'text', 'done', 'id']) expect(queries).toContain(field);
    expect(document).not.toBe('');
  });

  describe.each(['document cache', 'Graphcache'] as const)('with %s', (cache) => {
    const exchange = cache === 'Graphcache' ? ('graphcache' as const) : undefined;

    it.each([
      ['development', true],
      ['production', false],
    ] as const)(
      'is lazy: nothing is requested until something observes it, then page one (%s build)',
      async (_build, verify) => {
        const run = await fresh(verify ? dev : prod, verify, exchange);
        const { feed } = await run.load<Queries>('queries.ts');
        const { texts } = await run.load<{ texts(): string[] }>('view.ts');
        // Read with nothing observing: nothing yet, and nothing sent.
        expect(feed.pages.value).toEqual([]);
        expect(feed.loading.peek()).toBe(true);
        await sleep(20);
        expect(run.sent).toEqual([]);
        const seen: string[][] = [];
        const stop = effect(() => void seen.push(texts()));
        await until(() => expect(seen.at(-1)).toEqual(['t1+', 't3']));
        expect(feed.hasMore.peek()).toBe(true);
        expect(feed.loading.peek()).toBe(false);
        await feed.loadMore();
        await until(() => expect(seen.at(-1)).toEqual(['t1+', 't3', 't5', 't7+']));
        expect(feed.hasMore.peek()).toBe(false);
        expect(run.pages()).toEqual(['OPEN -', 'OPEN t3']);
        stop();
      },
    );

    it('is shared: two subscribers, one chain of pages', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed } = await run.load<Queries>('queries.ts');
      const { texts } = await run.load<{ texts(): string[] }>('view.ts');
      const a: string[][] = [];
      const b: string[][] = [];
      const stopA = effect(() => void a.push(texts()));
      const stopB = effect(() => void b.push(texts()));
      await until(() => expect(b.at(-1)).toEqual(['t1+', 't3']));
      await feed.loadMore();
      await until(() => expect(a.at(-1)).toEqual(['t1+', 't3', 't5', 't7+']));
      expect(b.at(-1)).toEqual(['t1+', 't3', 't5', 't7+']);
      expect(run.pages()).toEqual(['OPEN -', 'OPEN t3']);
      stopA();
      stopB();
    });

    it('loadMore() while a page loads: the same promise, one request', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed } = await run.load<Queries>('queries.ts');
      const stop = effect(() => void feed.pages.value);
      await until(() => expect(feed.pages.peek()).toHaveLength(1));
      const first = feed.loadMore();
      const second = feed.loadMore();
      expect(feed.loading.peek()).toBe(true);
      await Promise.all([first, second]);
      expect(feed.pages.peek()).toHaveLength(2);
      expect(run.pages()).toEqual(['OPEN -', 'OPEN t3']);
      stop();
    });

    it('a new argument during loadMore(): page one of the new one, and the call is done', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed, filter } = await run.load<Queries>('queries.ts');
      const { texts } = await run.load<{ texts(): string[] }>('view.ts');
      const seen: string[][] = [];
      const stop = effect(() => void seen.push(texts()));
      await until(() => expect(seen.at(-1)).toEqual(['t1+', 't3']));
      let release!: () => void;
      run.control.hold = new Promise<void>((resolve) => (release = resolve));
      const more = feed.loadMore();
      await until(() => expect(run.pages()).toEqual(['OPEN -', 'OPEN t3']));
      filter.value = { status: 'DONE' };
      run.control.hold = undefined;
      release();
      await more;
      await until(() => expect(seen.at(-1)).toEqual(['t2', 't4+']));
      await sleep(20);
      // The page of the old argument never shows.
      expect(seen.some((texts) => texts.includes('t5'))).toBe(false);
      expect(run.pages()).toEqual(['OPEN -', 'OPEN t3', 'DONE -']);
      stop();
    });

    it('refetch(feed) during loadMore(): every page again, from the first', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed } = await run.load<Queries>('queries.ts');
      const stop = effect(() => void feed.pages.value);
      await until(() => expect(feed.pages.peek()).toHaveLength(1));
      const more = feed.loadMore();
      const refetched = refetch(feed);
      await Promise.all([more, refetched]);
      await until(() => expect(feed.pages.peek()).toHaveLength(2));
      expect(run.pages()[0]).toBe('OPEN -');
      expect(run.pages().filter((page) => page === 'OPEN -').length).toBe(2);
      expect(isStale(feed)).toBe(false);
      expect(errorsOf(feed)).toEqual([]);
      stop();
    });

    it('dispose(): nothing is requested after it, and the pages shown stay', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed } = await run.load<Queries>('queries.ts');
      const stop = effect(() => void feed.pages.value);
      await until(() => expect(feed.pages.peek()).toHaveLength(1));
      feed.dispose();
      await feed.loadMore();
      await sleep(20);
      expect(run.pages()).toEqual(['OPEN -']);
      expect(feed.pages.peek()).toHaveLength(1);
      expect(feed.loading.peek()).toBe(false);
      stop();
    });

    it.each(['a GraphQL error', 'a network error'] as const)(
      'a first page that failed with %s shows in error with no pages, and retry() asks for it again',
      async (how) => {
        const run = await fresh(dev, true, exchange);
        const { feed } = await run.load<Queries>('queries.ts');
        if (how === 'a network error') run.control.offline = true;
        else run.control.fail = true;
        const stop = effect(() => void feed.pages.value);
        await until(() =>
          expect(feed.error.peek()).toMatchObject({
            message: expect.stringMatching(/The server is down|Failed to fetch/),
          }),
        );
        expect(feed.pages.peek()).toEqual([]);
        expect(feed.loading.peek()).toBe(false);
        run.control.fail = false;
        run.control.offline = false;
        await feed.retry();
        await until(() => expect(feed.pages.peek()).toHaveLength(1));
        expect(feed.error.peek()).toBeUndefined();
        expect(run.pages()).toEqual(['OPEN -', 'OPEN -']);
        stop();
      },
    );

    it('a failed page shows in error, and retry() asks for it again', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed } = await run.load<Queries>('queries.ts');
      const stop = effect(() => void feed.pages.value);
      await until(() => expect(feed.pages.peek()).toHaveLength(1));
      run.control.fail = true;
      await feed.loadMore();
      expect(feed.error.peek()).toMatchObject({
        message: expect.stringContaining('The server is down'),
        during: 'page',
      });
      expect(feed.pages.peek()).toHaveLength(1);
      run.control.fail = false;
      await feed.retry();
      await until(() => expect(feed.pages.peek()).toHaveLength(2));
      expect(feed.error.peek()).toBeUndefined();
      stop();
    });

    it('an optimistic insert and remove show in pages while the mutation runs, and go back when the server refuses', async () => {
      const run = await fresh(dev, true, exchange);
      const { feed } = await run.load<Queries>('queries.ts');
      const { texts } = await run.load<{ texts(): string[] }>('view.ts');
      const { add, removeFirst } = await run.load<{
        add(text: string): Promise<unknown>;
        removeFirst(): Promise<unknown>;
      }>('edit.ts');
      const seen: string[][] = [];
      const stop = effect(() => void seen.push(texts()));
      await until(() => expect(seen.at(-1)).toEqual(['t1+', 't3']));
      let release!: () => void;
      run.control.hold = new Promise<void>((resolve) => (release = resolve));
      run.control.fail = true;
      const adding = add('new').catch(() => {});
      await until(() => expect(seen.at(-1)).toEqual(['new', 't1+', 't3']));
      run.control.hold = undefined;
      release();
      await adding;
      await until(() => expect(seen.at(-1)).toEqual(['t1+', 't3']));
      run.control.hold = new Promise<void>((resolve) => (release = resolve));
      const removing = removeFirst().catch(() => {});
      await until(() => expect(seen.at(-1)).toEqual(['t3']));
      run.control.hold = undefined;
      release();
      await removing;
      await until(() => expect(seen.at(-1)).toEqual(['t1+', 't3']));
      // Confirmed: the server's list after it.
      run.control.fail = false;
      await add('new');
      await until(() => expect(seen.at(-1)?.[0]).toBe('new'));
      expect(feed.error.peek()).toBeUndefined();
      stop();
    });

    it('keepPrevious: the pages of the previous argument stay, stale, until the new first page is in', async () => {
      const run = await fresh(dev, true, exchange);
      const { kept, filter } = await run.load<Queries>('queries.ts');
      const { ids } = await run.load<{ ids(): string[] }>('kept.ts');
      const seen: string[][] = [];
      const stop = effect(() => void seen.push(ids()));
      await until(() => expect(seen.at(-1)).toEqual(['t1', 't3']));
      expect(isStale(kept)).toBe(false);
      let release!: () => void;
      run.control.hold = new Promise<void>((resolve) => (release = resolve));
      filter.value = { status: 'DONE' };
      await until(() => expect(run.pages()).toEqual(['OPEN -', 'DONE -']));
      expect(seen.at(-1)).toEqual(['t1', 't3']);
      expect(isStale(kept)).toBe(true);
      expect(kept.loading.peek()).toBe(true);
      run.control.hold = undefined;
      release();
      await until(() => expect(seen.at(-1)).toEqual(['t2', 't4']));
      expect(isStale(kept)).toBe(false);
      // Never empty in between: from the first page of the first argument to the second's.
      expect(seen.slice(seen.findIndex((each) => each.length)).some((each) => !each.length)).toBe(false);
      stop();
    });
  });

  it('a Preact component renders the pages and loads more', async () => {
    const run = await fresh(dev, true);
    const { List } = await run.load<{ List: () => unknown }>('List.tsx');
    const container = window.document.createElement('div');
    await act(() => render(h(List as never, null), container as never));
    await until(() => expect(container.textContent).toBe('t1t3more'));
    await act(async () => (container.querySelector('#more') as unknown as { click(): void }).click());
    await until(() => expect(container.textContent).toBe('t1t3t5t7'));
    await act(() => render(null, container as never));
  });

  it('mockLive(feed, pages) shows the pages given, and requests nothing', async () => {
    const run = await fresh(dev, true);
    const { feed } = await run.load<Queries>('queries.ts');
    const { List } = await run.load<{ List: () => unknown }>('List.tsx');
    const page = {
      edges: [{ cursor: 'a', node: { __typename: 'Todo', id: 'a', text: 'mocked' } }],
      pageInfo: { hasNextPage: false, endCursor: null },
    };
    const undo = mockLive(feed as never, [page] as never);
    const container = window.document.createElement('div');
    await act(() => render(h(List as never, null), container as never));
    expect(container.textContent).toBe('mocked');
    await sleep(20);
    expect(run.sent).toEqual([]);
    undo();
    await act(() => render(null, container as never));
  });

  it('mockLive(feed, undefined, { loading: true }) goes on loading when a reader leaves, until it is undone', async () => {
    const run = await fresh(dev, true);
    const { feed } = await run.load<Queries>('queries.ts');
    const undo = mockLive(feed as never, undefined, { loading: true });
    const seen: boolean[] = [];
    const read = () => effect(() => void seen.push(feed.loading.value));
    read()();
    // A feed nobody reads any more ends in a microtask.
    await sleep(0);
    read()();
    expect(seen).toEqual([true, true]);
    expect(run.sent).toEqual([]);
    undo();
  });

  it('renders on a mockClient() fixture', async () => {
    const run = await fresh(dev, true);
    const table = schemaTable(SchemaModel.fromSDL(SDL)) as SchemaTable;
    const fixture = {
      query: {
        todoPages: {
          edges: [{ cursor: 'c', node: { id: '1', text: 'from the fixture', done: false } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    };
    const mocked = mockClientOf(table, fixture as never);
    // The feed of a connect() on the mock client, as a test that replaces the app's client has.
    const { todoFeed } = await run.load<{ todoFeed: unknown }>('queries.ts');
    const { connect } = await import('../src/signals.ts');
    const live = connect(mocked).live(todoFeed, { status: null }) as unknown as Feed;
    const seen: unknown[] = [];
    const stop = effect(() => void seen.push(live.pages.value));
    await until(() => expect(live.pages.peek()).toHaveLength(1));
    expect(JSON.stringify(live.pages.peek())).toContain('from the fixture');
    stop();
    live.dispose();
  });
});
