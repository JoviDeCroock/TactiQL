/**
 * Feed definitions (`definePages()`), compiled by the tactiql compiler on both backends and
 * run on React and Preact against an in-process GraphQL server: what readers in several
 * modules add to the one operation, `startPages(definition, arg)` in components,
 * `api.preload()` before the first render, and `api.pages()` in a loop. Each twice: as written,
 * and as a `{ previous }` definition over the list's mirror (`todoHistory`, the todos reversed,
 * read from its end), whose readers read it back the forward way: the same requests and screens,
 * except where a `{ previous }` feed is meant to differ (an insert at its end asks nothing again).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Compiler,
  resolveConfig,
  SchemaModel,
  schemaTable,
  screenFixtureOf,
  type BackendName,
} from '../../compiler/src/index.ts';
import { fixtureTsconfig } from './compiled-project.ts';
import { mockClientOf, type SchemaTable } from '../src/testing.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = dirname(fileURLToPath(import.meta.url));
const sources = join(here, '..', 'src');
const scratch = join(here, '.scratch', `feed-definitions-${process.pid}`);

const SDL = `
enum Status { OPEN DONE }
type Query {
  todoPages(first: Int!, after: String, status: Status): TodoConnection!
  todoHistory(last: Int!, before: String, status: Status): TodoConnection!
}
type Todo { id: ID! text: String! done: Boolean! status: Status! }
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String hasPreviousPage: Boolean! startCursor: String }
type Mutation { addTodo(text: String!): Todo! removeTodo(id: ID!): Todo }
`;
const schema = buildSchema(SDL);

const FILES: Record<string, string> = {
  'queries.ts': `import { definePages, type Status } from './graphql';

const SIZE = 2;

export const todoFeed = definePages(
  (query, after: string | null = null, filter: { status: Status | null } = { status: null }) =>
    query.todoPages({ first: SIZE, after, status: filter.status }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);
`,
  // A reader that renders the items in another module, which reads their text.
  'Feed.tsx': `import { startPages, type Status } from './graphql';
import { todoFeed } from './queries';
import { Row } from './Row';

export function Feed({ status, id }: { status: Status | null; id: string }) {
  const feed = startPages(todoFeed, { status });
  return (
    <div id={id}>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.cursor} todo={edge.node} />)}</ul>
      {feed.hasMore && <button id={\`\${id}-more\`} onClick={() => feed.loadMore()}>more</button>}
    </div>
  );
}
`,
  // Optimistic edits of a feed of the definition: a new todo first, the first one gone.
  'Edit.tsx': `import { startMutation, startPages, temporaryId } from './graphql';
import { todoFeed } from './queries';
import { Row } from './Row';

export function Edit() {
  const feed = startPages(todoFeed, { status: 'OPEN' });
  const mutation = startMutation();
  const todos = feed.pages.flatMap((page) => page.edges).map((edge) => edge.node);
  const add = () => mutation.addTodo({ text: 'new' }, { insert: { into: feed, value: { id: temporaryId(), text: 'new', done: false } } }).catch(() => {});
  const remove = () => mutation.removeTodo({ id: todos[0]!.id }, { remove: { from: feed, value: todos[0]! } }).catch(() => {});
  return (
    <div>
      <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>
      <button id="add" onClick={() => void add()}>add</button>
      <button id="remove" onClick={() => void remove()}>remove</button>
    </div>
  );
}
`,
  'Row.tsx': `import type { Todo } from './graphql';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}</li>;
}
`,
  // A script: what its loop reads (done) is part of the operation too.
  'script.ts': `import { connect, type Client, type Status } from './graphql';
import { todoFeed } from './queries';

export async function texts(client: Client, status: Status | null, options: { stopAt?: number; signal?: AbortSignal } = {}) {
  const out: string[] = [];
  for await (const page of connect(client).pages(todoFeed, { status }, { signal: options.signal })) {
    for (const edge of page.edges) out.push(\`\${edge.node.text}\${edge.node.done ? '+' : ''}\`);
    if (options.stopAt !== undefined && out.length >= options.stopAt) break;
  }
  return out;
}

export function preload(client: Client, status: Status | null) {
  return connect(client).preload(todoFeed, { status });
}
`,
};

type Direction = 'next' | 'previous';

/**
 * The modules as a `{ previous }` feed over the list's mirror: the definition reads `todoHistory`
 * from its end (its page parameter keeps its name, so the requests send the same `$after`), the
 * readers read the pages and their edges the other way round, and the insert goes at the
 * mirror's end (the forward list's start).
 */
function mirrorFiles(files: Record<string, string>): Record<string, string> {
  const swaps: [string, string][] = [
    [
      'query.todoPages({ first: SIZE, after, status: filter.status })',
      'query.todoHistory({ last: SIZE, before: after, status: filter.status })',
    ],
    [
      '(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),',
      '{ previous: (page) => (page.pageInfo.hasPreviousPage ? page.pageInfo.startCursor : null) },',
    ],
    ['feed.pages.flatMap((page) => page.edges)', 'feed.pages.toReversed().flatMap((page) => page.edges.toReversed())'],
    ['feed.hasMore', 'feed.hasPrevious'],
    ['feed.loadMore()', 'feed.loadPrevious()'],
    [
      "value: { id: temporaryId(), text: 'new', done: false } } }",
      "value: { id: temporaryId(), text: 'new', done: false }, at: 'end' } }",
    ],
    ['for (const edge of page.edges)', 'for (const edge of page.edges.toReversed())'],
  ];
  const out: Record<string, string> = {};
  for (const [file, text] of Object.entries(files)) {
    out[file] = swaps.reduce((written, [from, to]) => written.replaceAll(from, to), text);
  }
  for (const [from] of swaps) {
    if (!Object.values(files).some((text) => text.includes(from)))
      throw new Error(`mirrorFiles: no module writes ${from}`);
  }
  return out;
}

/** Compiled once per backend and direction; each view library loads the modules with its own runtime entry and JSX. */
async function compile(backend: BackendName, direction: Direction) {
  const root = join(scratch, `${backend}-${direction}`);
  const files = direction === 'previous' ? mirrorFiles(FILES) : FILES;
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(join(root, 'tsconfig.json'), fixtureTsconfig('react'));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(root, 'src', file), text);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend, runtime: '@tactiql/runtime/react' });
  const compiler = await Compiler.create(config);
  const { diagnostics, operations } = compiler.check();
  const code = new Map<string, string>();
  for (const file of ['graphql.ts', ...Object.keys(files)]) {
    const path = join(root, 'src', file);
    code.set(
      file,
      (file === 'graphql.ts' ? undefined : compiler.transform(path, undefined, { verify: true })?.code) ??
        readFileSync(path, 'utf8'),
    );
  }
  const documents = operations.map((operation) => operation.document ?? '');
  // What `tactiql print --fixture Feed` prints for the screen.
  const fixture = screenFixtureOf(compiler, 'Feed', { files: [join(root, 'src', 'Feed.tsx')] })?.code;
  compiler.close();
  /** The modules for a view library, written where the test imports them from. */
  const write = (view: 'react' | 'preact') => {
    const out = join(root, view);
    mkdirSync(out, { recursive: true });
    for (const [file, text] of code) {
      const resolved = text.replace(
        /(["'])@tactiql\/runtime(?:\/(\w+))?\1/g,
        (_match, quote: string, entry: string | undefined) =>
          `${quote}${join(sources, `${entry === 'react' ? view : (entry ?? 'index')}.ts`)}${quote}`,
      );
      writeFileSync(join(out, file), (file.endsWith('.tsx') ? `/** @jsxImportSource ${view} */\n` : '') + resolved);
    }
    return async <T>(entry: string) => (await import(pathToFileURL(join(out, entry)).href)) as T;
  };
  return { diagnostics, documents, fixture, write };
}

interface Todo {
  id: string;
  text: string;
  done: boolean;
  status: 'OPEN' | 'DONE';
}

/** A server of seven todos whose `todoPages` pages by cursor; it can hold or fail requests, and counts them. */
async function server() {
  const { Client, cacheExchange, fetchExchange } = await import('@urql/core');
  const todos: Todo[] = Array.from({ length: 7 }, (_, index) => ({
    id: `t${index + 1}`,
    text: `t${index + 1}`,
    done: index % 3 === 0,
    status: index % 2 ? 'DONE' : 'OPEN',
  }));
  const sent: { after: string | null; status: string | null }[] = [];
  const control = { fail: false, hold: undefined as Promise<void> | undefined };
  const rootValue = {
    addTodo: ({ text }: { text: string }) => {
      const todo: Todo = { id: `t${todos.length + 1}`, text, done: false, status: 'OPEN' };
      todos.unshift(todo);
      return todo;
    },
    removeTodo: ({ id }: { id: string }) => {
      const index = todos.findIndex((todo) => todo.id === id);
      return index < 0 ? null : todos.splice(index, 1)[0];
    },
    todoPages: ({ first, after, status }: { first: number; after?: string | null; status?: string | null }) => {
      const matching = todos.filter((todo) => !status || todo.status === status);
      const start = after ? matching.findIndex((todo) => todo.id === after) + 1 : 0;
      const nodes = matching.slice(start, start + first);
      return {
        edges: nodes.map((node) => ({ cursor: node.id, node })),
        pageInfo: {
          hasNextPage: start + first < matching.length,
          endCursor: nodes.at(-1)?.id ?? null,
          hasPreviousPage: false,
          startCursor: null,
        },
      };
    },
    // The mirror: the matching todos reversed, read from its end (page one is its last `last`).
    todoHistory: ({ last, before, status }: { last: number; before?: string | null; status?: string | null }) => {
      const list = todos.filter((todo) => !status || todo.status === status).reverse();
      const end = before ? list.findIndex((todo) => todo.id === before) : list.length;
      const start = Math.max(0, end - last);
      const nodes = list.slice(start, end);
      return {
        edges: nodes.map((node) => ({ cursor: node.id, node })),
        pageInfo: {
          hasNextPage: false,
          endCursor: null,
          hasPreviousPage: start > 0,
          startCursor: nodes[0]?.id ?? null,
        },
      };
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    sent.push({
      after: (body.variables?.after as string | null | undefined) ?? null,
      status: (body.variables?.status as string | null | undefined) ?? null,
    });
    if (control.hold) await control.hold;
    if (control.fail) return Response.json({ errors: [{ message: 'The server is down' }] });
    return Response.json(await graphql({ schema, source: body.query, variableValues: body.variables, rootValue }));
  };
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange],
    preferGetMethod: false,
    fetch: fetch as never,
  });
  return { client, sent, control };
}

/** What a test builds its tree with: `createElement` or Preact's `h`. */
type Create = (type: unknown, props?: object | null, ...children: unknown[]) => unknown;
interface Screen {
  text(): string;
  click(selector: string): Promise<void>;
  unmount(): Promise<void>;
}

/** Renders with React or Preact, under a Provider, a Suspense boundary and an error boundary. */
async function views(
  view: 'react' | 'preact',
): Promise<(client: unknown, tree: (h: Create) => unknown) => Promise<Screen>> {
  if (view === 'react') {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { Provider } = await import('../src/react.ts');
    class Boundary extends React.Component<{ children?: unknown }, { error?: Error }> {
      override state: { error?: Error } = {};
      static getDerivedStateFromError(error: Error) {
        return { error };
      }
      override render() {
        return this.state.error
          ? React.createElement('p', null, `error: ${this.state.error.message}`)
          : (this.props.children as never);
      }
    }
    return async (client, tree) => {
      const container = window.document.createElement('div') as unknown as HTMLElement;
      const root = createRoot(container);
      await React.act(async () =>
        root.render(
          React.createElement(
            Provider,
            { value: client as never },
            React.createElement(
              Boundary,
              null,
              React.createElement(
                React.Suspense,
                { fallback: React.createElement('p', null, 'Loading') },
                tree(React.createElement as Create) as never,
              ),
            ),
          ),
        ),
      );
      return {
        text: () => container.textContent ?? '',
        click: (selector: string) =>
          React.act(async () => (container.querySelector(selector) as unknown as { click(): void }).click()),
        unmount: () => React.act(async () => root.unmount()),
      };
    };
  }
  const { h, render, Component } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { Suspense } = await import('preact/compat');
  const { Provider } = await import('../src/preact.ts');
  class Boundary extends Component<{ children?: unknown }, { error?: Error }> {
    override state: { error?: Error } = {};
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    override render() {
      return this.state.error ? h('p', null, `error: ${this.state.error.message}`) : (this.props.children as never);
    }
  }
  return async (client, tree) => {
    const container = window.document.createElement('div');
    await act(() =>
      render(
        h(
          Provider as never,
          { value: client },
          h(Boundary, null, h(Suspense as never, { fallback: h('p', null, 'Loading') }, tree(h as Create) as never)),
        ),
        container as never,
      ),
    );
    return {
      text: () => container.textContent ?? '',
      click: async (selector: string) =>
        void (await act(() => (container.querySelector(selector) as unknown as { click(): void }).click())),
      unmount: async () => void (await act(() => render(null, container as never))),
    };
  };
}

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<[BackendName, Direction]>([
  ['typescript', 'next'],
  ['tsrs', 'next'],
  ['typescript', 'previous'],
  ['tsrs', 'previous'],
])('feed definitions, compiled (%s, %s)', (backend, direction) => {
  const mirrored = direction === 'previous';
  let built: Awaited<ReturnType<typeof compile>>;
  beforeAll(async () => {
    built = await compile(backend, direction);
  }, compileLimit(24));

  it('compiles without diagnostics, into one operation with what every reader reads, in any module', () => {
    expect(
      built.diagnostics.map(
        (diagnostic) =>
          `${diagnostic.file.split('/').pop()}:${diagnostic.line} ${diagnostic.code} ${diagnostic.message}`,
      ),
    ).toEqual([]);
    const [document, ...others] = built.documents.filter((text) => text.includes('todoFeedPagesQuery'));
    expect(others).toEqual([]);
    // The page function's own reads (the cursor and pageInfo for the next page), the component's
    // (the edge's cursor), the row's (text, through its fragment) and the script's (done).
    expect(document).toMatch(/^query queries_todoFeedPagesQuery\(\$after: String, \$status: Status\) \{/);
    for (const field of [
      'cursor',
      mirrored ? 'startCursor' : 'endCursor',
      mirrored ? 'hasPreviousPage' : 'hasNextPage',
      'text',
      'done',
    ])
      expect(document).toContain(field);
    expect(document).toContain(mirrored ? 'todoHistory' : 'todoPages');
    expect(document).not.toMatch(/\bstatus\s*\n/);
  });

  describe.each(['react', 'preact'] as const)('on %s', (view) => {
    let mount: Awaited<ReturnType<typeof views>>;
    let load: <T>(entry: string) => Promise<T>;
    beforeAll(async () => {
      mount = await views(view);
      load = built.write(view);
    });

    type Feed = (props: { status: string | null; id: string }) => unknown;

    it('startPages(definition, arg) renders the first page, and loadMore() the next ones', async () => {
      const { Feed } = await load<{ Feed: Feed }>('Feed.tsx');
      const api = await server();
      const screen = await mount(api.client, (h) => h(Feed as never, { status: 'OPEN', id: 'open' }));
      await until(() => expect(screen.text()).toBe('t1t3more'));
      await screen.click('#open-more');
      await until(() => expect(screen.text()).toBe('t1t3t5t7'));
      expect(api.sent).toEqual([
        { after: null, status: 'OPEN' },
        { after: 't3', status: 'OPEN' },
      ]);
      await screen.unmount();
    });

    it('two components on one definition share its pages with the same argument, and not with another', async () => {
      const { Feed } = await load<{ Feed: Feed }>('Feed.tsx');
      const api = await server();
      const screen = await mount(api.client, (h) => [
        h(Feed as never, { key: 'a', status: 'OPEN', id: 'a' }),
        h(Feed as never, { key: 'b', status: 'OPEN', id: 'b' }),
        h(Feed as never, { key: 'c', status: 'DONE', id: 'c' }),
      ]);
      await until(() => expect(screen.text()).toBe('t1t3moret1t3moret2t4more'));
      expect(api.sent).toEqual([
        { after: null, status: 'OPEN' },
        { after: null, status: 'DONE' },
      ]);
      await screen.unmount();
    });

    it('api.preload(definition, arg) before the first render: the render uses it, finished or in flight', async () => {
      const { Feed } = await load<{ Feed: Feed }>('Feed.tsx');
      const { preload } = await load<{ preload(client: unknown, status: string | null): Promise<void> }>('script.ts');
      // Finished before the render.
      const api = await server();
      await preload(api.client, 'OPEN');
      const screen = await mount(api.client, (h) => h(Feed as never, { status: 'OPEN', id: 'open' }));
      await until(() => expect(screen.text()).toBe('t1t3more'));
      expect(api.sent).toEqual([{ after: null, status: 'OPEN' }]);
      await screen.unmount();
      // In flight when the render starts.
      const held = await server();
      let release!: () => void;
      held.control.hold = new Promise<void>((resolve) => (release = resolve));
      const preloading = preload(held.client, 'DONE');
      const second = await mount(held.client, (h) => h(Feed as never, { status: 'DONE', id: 'done' }));
      expect(second.text()).toBe('Loading');
      held.control.hold = undefined;
      release();
      await preloading;
      await until(() => expect(second.text()).toBe('t2t4more'));
      expect(held.sent).toEqual([{ after: null, status: 'DONE' }]);
      await second.unmount();
    });

    it('a failed preload: the first render asks again', async () => {
      const { Feed } = await load<{ Feed: Feed }>('Feed.tsx');
      const { preload } = await load<{ preload(client: unknown, status: string | null): Promise<void> }>('script.ts');
      const api = await server();
      api.control.fail = true;
      await preload(api.client, 'OPEN');
      api.control.fail = false;
      const screen = await mount(api.client, (h) => h(Feed as never, { status: 'OPEN', id: 'open' }));
      await until(() => expect(screen.text()).toBe('t1t3more'));
      expect(api.sent).toEqual([
        { after: null, status: 'OPEN' },
        { after: null, status: 'OPEN' },
      ]);
      await screen.unmount();
    });

    it('renders on the mockClient() fixture tactiql print --fixture prints for it', async () => {
      const { Feed } = await load<{ Feed: Feed }>('Feed.tsx');
      expect(built.fixture).toContain(mirrored ? 'todoHistory' : 'todoPages');
      const table = schemaTable(SchemaModel.fromSDL(SDL)) as SchemaTable;
      const client = new Function('mockClient', `return ${built.fixture};`)((fixture: object) =>
        mockClientOf(table, fixture as never),
      );
      const screen = await mount(client, (h) => h(Feed as never, { status: null, id: 'all' }));
      // The printed first page says a next one exists (the next has none): "more" shows.
      await until(() => expect(screen.text()).toBe('textmore'));
      await screen.unmount();
    });

    describe('optimistic edits of a feed of the definition', () => {
      type Edit = () => unknown;
      const button = (label: string) => `#${label}`;

      it('shows an inserted todo while the mutation runs, then what the server answers', async () => {
        const { Edit } = await load<{ Edit: Edit }>('Edit.tsx');
        const api = await server();
        const screen = await mount(api.client, (h) => h(Edit as never));
        await until(() => expect(screen.text()).toBe('t1t3addremove'));
        let release!: () => void;
        api.control.hold = new Promise<void>((resolve) => (release = resolve));
        await screen.click(button('add'));
        await until(() => expect(screen.text()).toBe('newt1t3addremove'));
        api.control.hold = undefined;
        release();
        if (mirrored) {
          // At the mirror's end, where page one is anchored: the server's todo takes the value's
          // place, and no page is asked again (the feed's page, then the mutation).
          await until(() => expect(api.sent).toHaveLength(2));
          await new Promise((resolve) => setTimeout(resolve, 20));
          expect(screen.text()).toBe('newt1t3addremove');
          expect(api.sent).toEqual([
            { after: null, status: 'OPEN' },
            { after: null, status: null },
          ]);
        } else {
          // The server put it first: page one is it and t1 now.
          await until(() => expect(screen.text()).toBe('newt1addremove'));
        }
        await screen.unmount();
      });

      it('takes an inserted todo back when the server refuses the mutation', async () => {
        const { Edit } = await load<{ Edit: Edit }>('Edit.tsx');
        const api = await server();
        const screen = await mount(api.client, (h) => h(Edit as never));
        await until(() => expect(screen.text()).toBe('t1t3addremove'));
        let release!: () => void;
        api.control.hold = new Promise<void>((resolve) => (release = resolve));
        api.control.fail = true;
        await screen.click(button('add'));
        await until(() => expect(screen.text()).toBe('newt1t3addremove'));
        api.control.hold = undefined;
        release();
        await until(() => expect(screen.text()).toBe('t1t3addremove'));
        await screen.unmount();
      });

      it('hides a removed todo while the mutation runs, and shows it again when the server refuses', async () => {
        const { Edit } = await load<{ Edit: Edit }>('Edit.tsx');
        const api = await server();
        const screen = await mount(api.client, (h) => h(Edit as never));
        await until(() => expect(screen.text()).toBe('t1t3addremove'));
        let release!: () => void;
        api.control.hold = new Promise<void>((resolve) => (release = resolve));
        api.control.fail = true;
        await screen.click(button('remove'));
        await until(() => expect(screen.text()).toBe('t3addremove'));
        api.control.hold = undefined;
        release();
        await until(() => expect(screen.text()).toBe('t1t3addremove'));
        await screen.unmount();
      });
    });
  });

  describe('api.pages(definition, arg)', () => {
    type Texts = (
      client: unknown,
      status: string | null,
      options?: { stopAt?: number; signal?: AbortSignal },
    ) => Promise<string[]>;
    let texts: Texts;
    beforeAll(async () => {
      texts = (await built.write('preact')<{ texts: Texts }>('script.ts')).texts;
    });

    it('iterates every page, one request each, until the next function says there is none', async () => {
      const api = await server();
      expect(await texts(api.client, null)).toEqual(['t1+', 't2', 't3', 't4+', 't5', 't6', 't7+']);
      expect(api.sent.map((request) => request.after)).toEqual([null, 't2', 't4', 't6']);
    });

    it('requests nothing more once the loop is left', async () => {
      const api = await server();
      expect(await texts(api.client, 'OPEN', { stopAt: 2 })).toEqual(['t1+', 't3']);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(api.sent).toEqual([{ after: null, status: 'OPEN' }]);
    });

    it('rejects when a page fails, with the GraphQL error', async () => {
      const api = await server();
      api.control.fail = true;
      await expect(texts(api.client, 'OPEN')).rejects.toThrow('The server is down');
    });

    it('rejects with the reason of an aborted signal, and requests nothing after it', async () => {
      const api = await server();
      const controller = new AbortController();
      let release!: () => void;
      api.control.hold = new Promise<void>((resolve) => (release = resolve));
      const running = texts(api.client, null, { signal: controller.signal });
      await until(() => expect(api.sent.length).toBe(1));
      controller.abort(new Error('left the page'));
      await expect(running).rejects.toThrow('left the page');
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(api.sent.length).toBe(1);
    });
  });
});
