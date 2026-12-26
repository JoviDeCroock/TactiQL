/**
 * The guide's `<Later>` example (`src/TodoPage.tsx` under "A slow part of a page" in
 * docs/guide/later.md, taken from the guide itself) compiled by the tactiql compiler, once for React and once for
 * Preact, and run on this runtime against graphql-js 17.1 answering `@defer` over
 * `multipart/mixed` (`incremental.ts`): the compiler writes the part and `$parts`, the
 * runtime shows the header with the first payload and the comments when their part comes, in
 * one request. A development build: the guard is on.
 */
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cacheExchange, composeExchanges } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { connect } from '../src/client.ts';
import { afterCacheExchange, toDocument } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { createDeferServer, gate, sdl } from './incremental.ts';
import { until } from './scenarios.ts';
import { build as compileProject, scratch, viewOf as projectView } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const here = dirname(fileURLToPath(import.meta.url));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The guide's example (docs/guide/later.md), as the guide shows it. */
const readme = readFileSync(join(here, '..', '..', '..', 'docs', 'guide', 'later.md'), 'utf8');
const example = /```tsx\n(\/\/ src\/TodoPage\.tsx\nimport \{ Later, startQuery[\s\S]*?)```/.exec(readme)?.[1];

type Framework = 'react' | 'preact';

/**
 * A part whose child reads a field under a guard, and a `pending` that reads data (QA10 #3, #7): the
 * parent reads `text`, which the part's `has` would hold at once; what `pending` renders comes with
 * the first payload.
 */
const parts = `import { Later, startQuery, type Todo } from './graphql';

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Details({ todo, open }: { todo: Todo; open: boolean }) {
  return <p>{todo.text}:{open && todo.comments({ first: 5 }).map((comment) => comment.body).join(',')}</p>;
}

export function Guarded({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <div>{todo.text}<Later pending="waiting"><Details todo={todo} open={open} /></Later></div>;
}

export function PendingReads({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <Later pending={<Title todo={todo} />}><Comments todo={todo} /></Later>;
}
`;

/** Other modules of the project, and settings the config adds. */
interface Extras {
  files?: Record<string, string>;
  /** The project's folder, when another project of the file ran already (an import of the same path is the module imported first). */
  project?: string;
  config?: { signals?: boolean; refetch?: Record<string, string> };
}

/** Compiles the page and the other modules with the shared helper (compiled-project.ts) and imports the page. */
async function build(framework: Framework, source = example!, page = 'TodoPage', extras: Extras = {}) {
  const file = `${page}.tsx`;
  const built = await compileProject(
    extras.project ?? page,
    framework,
    sdl,
    { ...extras.files, [file]: source },
    file,
    extras.config,
  );
  // Every diagnostic fails the build here, notes too.
  if (built.notes.length) throw new Error(built.notes.join('\n'));
  const exports = built.exports as Record<string, (props: Record<string, unknown>) => unknown>;
  return {
    TodoPage: exports.TodoPage!,
    page: exports,
    compiled: built.compiled[file]!,
    modules: built.compiled,
    out: built.out,
  };
}

const viewOf = (framework: Framework) => projectView(framework, window);

describe.each<Framework>(['react', 'preact'])("the guide's <Later> example, compiled (%s)", (framework) => {
  it(
    'the header comes with the first payload, the comments with their part: one request',
    async () => {
      expect(example, 'the guide has the example').toBeDefined();
      const { TodoPage, compiled } = await build(framework);
      // What the compiler handed <Later>: the part's label and the paths its children read.
      expect(compiled).toContain(
        '$parts={[{ label: "TodoPage_Comments", of: todo, has: [["comments_eff763b6","*","body"],["comments_eff763b6","*","id"]] }]}',
      );
      // Its query has a part: the module loads what follows a response in parts (`installLater()`, parts.ts).
      expect(compiled).toMatch(/import \{ installLater as (\$\w+) \} from "@tactiql\/runtime\/later";\1\(\);/);

      const server = createDeferServer();
      const comments = gate();
      server.hold = () => comments.promise;
      const client = server.client();
      const log = requestLog(client);
      const view = await viewOf(framework);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(
            QueryBoundary,
            { pending: 'loading page', fallback: (error: Error) => `failed: ${error.message}` },
            view.h(TodoPage, { id: 't1' }),
          ),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('firstLoading comments…'));
        comments.release();
        await until(() => expect(view.text()).toBe('firsthello'));
        expect(server.requests).toHaveLength(1);
        expect(server.payloads[0]!.length).toBeGreaterThan(1);
        expect(log.sent).toEqual(['query TodoPageQuery (mount)']);
        expect(log.parts).toEqual([
          'query TodoPageQuery: first part',
          'query TodoPageQuery: TodoPage_Comments at todo_ddac779b',
          'query TodoPageQuery: complete',
        ]);
      } finally {
        log.stop();
        view.unmount();
      }
    },
    compileLimit(1),
  );
});

describe.each<Framework>(['react', 'preact'])(
  "the guide's <Later> example with `refetch: { Todo: 'todo' }` in the config (%s)",
  (framework) => {
    it(
      'a part that failed: retry asks the part alone, by todo(id:), and the page shows it; the query is not asked again',
      async () => {
        // A project of its own: the modules of the example without the setting are imported already.
        const { TodoPage, modules } = await build(framework, example!, 'TodoPage', {
          project: 'TodoPageRetry',
          config: { refetch: { Todo: 'todo' } },
        });
        // The part's retry operation, as the compiler hands it to the runtime.
        const artifact = JSON.parse(/const \$tactiql_TodoPageQuery = (\{.*?\});/.exec(modules['TodoPage.tsx']!)![1]!);
        expect(artifact.parts[0].retry).toMatchObject({
          name: 'TodoPage_Comments_retry',
          by: 'todo',
          keys: { key_id: 'id' },
          variables: [],
        });
        expect(artifact.parts[0].retry.document.replace(/\s+/g, ' ')).toMatch(
          /^query TodoPage_Comments_retry\(\$key_id: ID!\) \{ todo\(id: \$key_id\) \{ __typename \.\.\. on Todo \{ id \} \.\.\.TodoPage_Comments_todo @defer\(label: "TodoPage_Comments"\) \} \}/,
        );

        const server = createDeferServer();
        server.failComments = (request) => request === 0;
        const client = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false }).client;
        const log = requestLog(client);
        const view = await viewOf(framework);
        const { Provider, QueryBoundary } = view.bindings;
        view.render(
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'loading page', fallback: (error: Error) => `failed: ${error.message}` },
              view.h(TodoPage, { id: 't1' }),
            ),
          ),
        );
        try {
          await until(() => expect(view.text()).toBe('firstTry again'));
          view.click('Try again');
          await until(() => expect(view.text()).toBe('firsthello'));
          expect(server.requests).toEqual([
            { operation: 'TodoPageQuery', variables: { id: 't1' } },
            { operation: 'TodoPage_Comments_retry', variables: { key_id: 't1' } },
          ]);
          expect(log.sent).toEqual([
            'query TodoPageQuery (mount)',
            'query TodoPage_Comments_retry (part: TodoPage_Comments)',
          ]);
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);

describe.each<Framework>(['react', 'preact'])(
  '<Later> compiled: a guarded read in the part, data in pending (%s)',
  (framework) => {
    it(
      "a part with a field under @include shows its children once the response is complete; pending shows the first payload's data",
      async () => {
        const { page, compiled } = await build(framework, parts, 'Parts');
        // Nothing tells the guarded part is in but the response being complete; Title comes with the first payload.
        expect(compiled).toContain('$parts={[{ label: "Parts_Guarded_Details", of: todo, has: [] }]}');
        expect(compiled).toContain(
          '<Later pending={<Title todo={todo} />} $parts={[{ label: "Parts_PendingReads_Comments"',
        );

        for (const [name, props, first, all] of [
          ['Guarded', { id: 't1', open: true }, 'firstwaiting', 'firstfirst:hello'],
          ['PendingReads', { id: 't2' }, 'second', 'hiyo'],
        ] as const) {
          const server = createDeferServer();
          const comments = gate();
          server.hold = () => comments.promise;
          const client = server.client();
          const view = await viewOf(framework);
          const { Provider, QueryBoundary } = view.bindings;
          view.render(
            view.h(
              Provider,
              { value: client },
              view.h(
                QueryBoundary,
                { pending: 'loading page', fallback: (error: Error) => `failed: ${error.message}` },
                view.h(page[name]!, props),
              ),
            ),
          );
          try {
            await until(() => expect([name, view.text()]).toEqual([name, first]));
            comments.release();
            await until(() => expect([name, view.text()]).toEqual([name, all]));
            expect(server.requests).toHaveLength(1);
          } finally {
            view.unmount();
          }
        }
      },
      compileLimit(1),
    );
  },
);

/**
 * `<Later>` in a feed's rows (AP-b's compiler side, `fixtures/later/src/later/feed.tsx`): a
 * root feed whose every page's request carries the part, and a feed under the viewer whose
 * page one comes with the viewer's query, under that query's label.
 */
const feeds = `import { Later, startPages, startQuery, type Todo } from './graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text}:<Later pending="…" fallback={(error: Error) => <b>failed: {error.message}</b>}><Comments todo={todo} /></Later></li>;
}

export function Feed() {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: 1, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <div>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.node.id} todo={edge.node} />)}</ul>
      {feed.hasMore ? <button onClick={() => void feed.loadMore()}>more</button> : 'end'}
    </div>
  );
}

export function Nested() {
  const viewer = startQuery().viewer;
  const feed = startPages(
    viewer,
    (user, after: string | null = null) => user.todoPages({ first: 1, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
    { refetchFrom: (query) => query.viewer },
  );
  return (
    <section>
      <h1>{viewer.name};</h1>
      <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <Row key={edge.node.id} todo={edge.node} />)}</ul>
      {feed.hasMore ? <button onClick={() => void feed.loadMore()}>more</button> : 'end'}
    </section>
  );
}
`;

/** A todo's comments held at the server, by request and todo, until the test releases them. */
function held(server: ReturnType<typeof createDeferServer>) {
  const gates = new Map<string, ReturnType<typeof gate<void>>>();
  const of = (request: number, todo: string) => {
    let held = gates.get(`${request}:${todo}`);
    if (!held) gates.set(`${request}:${todo}`, (held = gate()));
    return held;
  };
  server.hold = (request, todo) => of(request, todo).promise;
  return { release: (request: number, todo: string) => of(request, todo).release() };
}

const CACHES = {
  'document cache': (server: ReturnType<typeof createDeferServer>) => server.client(true),
  Graphcache: (server: ReturnType<typeof createDeferServer>) =>
    server.client(composeExchanges([graphcache(), afterCacheExchange()])),
  'no cache': (server: ReturnType<typeof createDeferServer>) => server.client(false),
  'event-stream': (server: ReturnType<typeof createDeferServer>) => server.client(true),
};
type Cache = keyof typeof CACHES;

describe.each<Framework>(['react', 'preact'])("<Later> compiled in a feed's rows (%s)", (framework) => {
  let built: Awaited<ReturnType<typeof build>>;
  beforeAll(async () => {
    built = await build(framework, feeds, 'Feeds');
  }, compileLimit(1));

  it.runIf(framework === 'react')(
    'what the compiler hands the runtime: the part at every row of the page, in each operation the rows come in',
    () => {
      const { compiled } = built;
      expect(compiled).toContain(
        '$parts={[{ label: "Feeds_Row_Comments", of: todo, has: [["comments_6b375b7f","*","body"],["comments_6b375b7f","*","id"]] }]}',
      );
      const parts = (name: string) =>
        JSON.parse(new RegExp(`const \\$tactiql_${name} = (\\{.*?\\});(?:const|\\s*import)`).exec(compiled)![1]!).parts;
      expect(parts('Feeds_Feed_feedPagesQuery')).toEqual([
        {
          label: 'Feeds_Row_Comments',
          fragment: 'Feeds_Comments_todo',
          path: ['todoPages_e94f39b5', 'edges', '*', 'node'],
        },
      ]);
      // The nested feed's page one comes with the viewer's query, under the same label.
      expect(parts('Feeds_NestedQuery')).toEqual([
        {
          label: 'Feeds_Row_Comments',
          fragment: 'Feeds_Comments_todo',
          path: ['viewer', 'todoPages_e94f39b5', 'edges', '*', 'node'],
        },
      ]);
      expect(parts('Feeds_Nested_feedPagesQuery')).toEqual([
        {
          label: 'Feeds_Row_Comments',
          fragment: 'Feeds_Comments_todo',
          path: ['viewer', 'todoPages_e94f39b5', 'edges', '*', 'node'],
        },
      ]);
    },
  );

  describe.each(Object.keys(CACHES) as Cache[])('%s', (cache) => {
    async function mount(name: 'Feed' | 'Nested') {
      const server = createDeferServer({ format: cache === 'event-stream' ? 'event-stream' : 'incremental' });
      const comments = held(server);
      const client = CACHES[cache](server);
      const log = requestLog(client);
      const view = await viewOf(framework);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(
            QueryBoundary,
            { pending: 'loading page', fallback: (error: Error) => `failed: ${error.message}` },
            view.h(built.page[name]!, {}),
          ),
        ),
      );
      return { server, comments, log, view, stop: () => (log.stop(), view.unmount()) };
    }

    it(
      'a root feed: each page shows its rows with the first payload, their comments when the part comes; one request a page',
      async () => {
        const { server, comments, log, view, stop } = await mount('Feed');
        try {
          await until(() => expect(view.text()).toBe('first:…more'));
          comments.release(0, 't1');
          await until(() => expect(view.text()).toBe('first:hellomore'));
          view.click('more');
          await until(() => expect(view.text()).toBe('first:hellosecond:…end'));
          comments.release(1, 't2');
          await until(() => expect(view.text()).toBe('first:hellosecond:hiyoend'));
          expect(server.requests.map((request) => [request.operation, request.variables])).toEqual([
            ['Feeds_Feed_feedPagesQuery', { after: null }],
            ['Feeds_Feed_feedPagesQuery', { after: 't1' }],
          ]);
          expect(log.parts).toEqual([
            'page Feeds_Feed_feedPagesQuery: first part',
            'page Feeds_Feed_feedPagesQuery: Feeds_Row_Comments at todoPages_e94f39b5.edges.0.node',
            'page Feeds_Feed_feedPagesQuery: complete',
            'page Feeds_Feed_feedPagesQuery: first part',
            'page Feeds_Feed_feedPagesQuery: Feeds_Row_Comments at todoPages_e94f39b5.edges.0.node',
            'page Feeds_Feed_feedPagesQuery: complete',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(1),
    );

    it(
      "a row's part that failed on page two: its fallback, page one and the row stay",
      async () => {
        const { server, comments, view, stop } = await mount('Feed');
        server.failComments = (request) => request === 1;
        try {
          comments.release(0, 't1');
          await until(() => expect(view.text()).toBe('first:hellomore'));
          view.click('more');
          await until(() => expect(view.text()).toBe('first:hellosecond:…end'));
          comments.release(1, 't2');
          await until(() =>
            expect(view.text()).toMatch(/^first:hellosecond:failed: .*the comments of t2 failed.*end$/),
          );
          expect(server.requests).toHaveLength(2);
        } finally {
          stop();
        }
      },
      compileLimit(1),
    );

    it(
      "a nested feed: page one comes with the viewer's query, its part under that query's label; page two with the pages query",
      async () => {
        const { server, comments, log, view, stop } = await mount('Nested');
        try {
          await until(() => expect(view.text()).toBe('me;first:…more'));
          comments.release(0, 't1');
          await until(() => expect(view.text()).toBe('me;first:hellomore'));
          view.click('more');
          await until(() => expect(view.text()).toBe('me;first:hellosecond:…end'));
          comments.release(1, 't2');
          await until(() => expect(view.text()).toBe('me;first:hellosecond:hiyoend'));
          expect(server.requests.map((request) => [request.operation, request.variables])).toEqual([
            ['Feeds_NestedQuery', {}],
            ['Feeds_Nested_feedPagesQuery', { after: 't1' }],
          ]);
          expect(log.parts).toEqual([
            'query Feeds_NestedQuery: first part',
            'query Feeds_NestedQuery: Feeds_Row_Comments at viewer.todoPages_e94f39b5.edges.0.node',
            'query Feeds_NestedQuery: complete',
            'page Feeds_Nested_feedPagesQuery: first part',
            'page Feeds_Nested_feedPagesQuery: Feeds_Row_Comments at viewer.todoPages_e94f39b5.edges.0.node',
            'page Feeds_Nested_feedPagesQuery: complete',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(1),
    );
  });
});

/**
 * `<Later>` over `api.live()` data (signals: true): the live query is defined and held in
 * `queries.ts`, read by a component in another module. The client is a signal the test sets,
 * `connect(signal)`, so one compiled project runs on each cache.
 */
const live = {
  'client.ts': `import { signal } from '@preact/signals';
import type { Client } from './graphql';

export const client = signal<Client | null>(null);
`,
  'queries.ts': `import { signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';
import { client } from './client';

const api = connect(client);
export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));
export const selected = signal('t1');
export const todo = api.live(todoQuery, selected);
`,
};
const liveView = `import { Later, type Todo } from './graphql';
import { todo } from './queries';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Live() {
  const current = todo.data.value;
  if (!current) return <p>{todo.error.value ? \`failed: \${todo.error.value.message}\` : 'loading'}</p>;
  return (
    <article>
      {current.text}:
      <Later pending="…" fallback={(error: Error, retry: () => void) => <button onClick={retry}>failed: {error.message}</button>}>
        <Comments todo={current} />
      </Later>
    </article>
  );
}
`;

describe('<Later> compiled over api.live() data (preact, signals)', () => {
  let built: Awaited<ReturnType<typeof build>>;
  let queries: { selected: { value: string }; todo: { data: { value: unknown } } };
  let session: { value: unknown };
  beforeAll(async () => {
    built = await build('preact', liveView, 'Live', { files: live, config: { signals: true } });
    queries = await import(pathToFileURL(join(built.out, 'queries.ts')).href);
    session = (await import(pathToFileURL(join(built.out, 'client.ts')).href)).client;
  }, compileLimit(1));

  it("what the compiler hands the runtime: the part in the live query's operation, $parts on the data it reads", () => {
    expect(built.compiled).toContain(
      '$parts={[{ label: "Live_Comments", of: current, has: [["comments_6b375b7f","*","body"],["comments_6b375b7f","*","id"]] }]}',
    );
    const artifact = JSON.parse(
      /const \$tactiql_queries_todoQueryQuery = (\{.*?\});/.exec(built.modules['queries.ts']!)![1]!,
    );
    expect(artifact.parts).toEqual([
      { label: 'Live_Comments', fragment: 'Live_Comments_todo', path: ['todo_ddac779b'] },
    ]);
  });

  describe.each(Object.keys(CACHES) as Cache[])('%s', (cache) => {
    async function mount() {
      const server = createDeferServer({ format: cache === 'event-stream' ? 'event-stream' : 'incremental' });
      const comments = held(server);
      const client = CACHES[cache](server);
      const log = requestLog(client);
      queries.selected.value = 't1';
      session.value = client;
      const view = await viewOf('preact');
      view.render(view.h(built.page.Live!, {}));
      return { server, comments, log, view, stop: () => (log.stop(), view.unmount(), (session.value = null)) };
    }

    it(
      'the first payload shows the todo, the part its comments; one request',
      async () => {
        const { server, comments, log, view, stop } = await mount();
        try {
          await until(() => expect(view.text()).toBe('first:…'));
          comments.release(0, 't1');
          await until(() => expect(view.text()).toBe('first:hello'));
          expect(server.requests.map((request) => [request.operation, request.variables])).toEqual([
            ['queries_todoQueryQuery', { id: 't1' }],
          ]);
          expect(log.parts).toEqual([
            'query queries_todoQueryQuery: first part',
            'query queries_todoQueryQuery: Live_Comments at todo_ddac779b',
            'query queries_todoQueryQuery: complete',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(1),
    );

    it(
      'another todo selected: its text with its first payload, its comments with their part',
      async () => {
        const { server, comments, view, stop } = await mount();
        try {
          comments.release(0, 't1');
          await until(() => expect(view.text()).toBe('first:hello'));
          queries.selected.value = 't2';
          await until(() => expect(view.text()).toBe('second:…'));
          comments.release(1, 't2');
          await until(() => expect(view.text()).toBe('second:hiyo'));
          expect(server.requests.map((request) => request.variables)).toEqual([{ id: 't1' }, { id: 't2' }]);
        } finally {
          stop();
        }
      },
      compileLimit(1),
    );

    it(
      'a part that failed: the fallback, the todo stays; retry asks once more and shows the part',
      async () => {
        const { server, comments, view, stop } = await mount();
        server.failComments = (request) => request === 0;
        try {
          await until(() => expect(view.text()).toBe('first:…'));
          comments.release(0, 't1');
          await until(() => expect(view.text()).toMatch(/^first:failed: .*the comments of t1 failed/));
          comments.release(1, 't1');
          view.click(view.text()!.slice('first:'.length));
          await until(() => expect(view.text()).toBe('first:hello'));
          expect(server.requests).toHaveLength(2);
        } finally {
          stop();
        }
      },
      compileLimit(1),
    );
  });
});

describe("<Later> compiled over api.live() data, with `refetch: { Todo: 'todo' }` in the config (preact, signals)", () => {
  it(
    'a part that failed: retry asks the part alone, and the live query shows it',
    async () => {
      const built = await build('preact', liveView, 'Live', {
        files: live,
        project: 'LiveRetry',
        config: { signals: true, refetch: { Todo: 'todo' } },
      });
      const queries = await import(pathToFileURL(join(built.out, 'queries.ts')).href);
      const session = (await import(pathToFileURL(join(built.out, 'client.ts')).href)).client;
      const server = createDeferServer();
      server.failComments = (request) => request === 0;
      const client = connect({ url: 'http://localhost/graphql', fetch: server.fetch, preferGetMethod: false }).client;
      const log = requestLog(client);
      queries.selected.value = 't1';
      session.value = client;
      const view = await viewOf('preact');
      view.render(view.h(built.page.Live!, {}));
      try {
        await until(() => expect(view.text()).toMatch(/^first:failed: .*the comments of t1 failed/));
        view.click();
        await until(() => expect(view.text()).toBe('first:hello'));
        expect(log.sent).toEqual([
          'query queries_todoQueryQuery (mount)',
          'query Live_Comments_retry (part: Live_Comments)',
        ]);
      } finally {
        log.stop();
        view.unmount();
        session.value = null;
      }
    },
    compileLimit(1),
  );
});

/** A page with a refetch the test calls, its comments in a `<Later>` that counts its fallback's renders. */
const refetching = `import { Later, refetch, startMutation, startQuery, type Todo } from './graphql';

export const handles: { refetch?: () => Promise<void>; rename?: (text: string) => Promise<unknown>; failed: number; renders: number; texts: string[] } = { failed: 0, renders: 0, texts: [] };

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Refetched({ id }: { id: string }) {
  const query = startQuery();
  const todo = query.todo({ id });
  const mutation = startMutation();
  handles.refetch = () => refetch(query);
  handles.rename = (text) => mutation.renameTodo({ id, text }).then((renamed) => renamed?.text);
  handles.renders++;
  if (!todo) return <p>Not found</p>;
  handles.texts.push(todo.text);
  return (
    <article>
      {todo.text};
      <Later pending="…" fallback={(error: Error) => (handles.failed++, <b>failed: {error.message}</b>)}>
        <Comments todo={todo} />
      </Later>
    </article>
  );
}
`;

describe.each<Framework>(['react', 'preact'])('<Later> compiled: a refetch whose part fails (%s)', (framework) => {
  let built: Awaited<ReturnType<typeof build>>;
  beforeAll(async () => {
    built = await build(framework, refetching, 'Refetching');
  }, compileLimit(1));

  it.each(Object.keys(CACHES) as Cache[])(
    'rejects and keeps the comments on screen, never the fallback; the next refetch shows (%s)',
    async (cache) => {
      const handles = built.page.handles as unknown as {
        refetch: () => Promise<void>;
        failed: number;
        renders: number;
      };
      handles.failed = 0;
      const server = createDeferServer({ format: cache === 'event-stream' ? 'event-stream' : 'incremental' });
      server.failComments = (request) => request === 1;
      const client = CACHES[cache](server);
      const view = await viewOf(framework);
      const { Provider, QueryBoundary } = view.bindings;
      view.render(
        view.h(
          Provider,
          { value: client },
          view.h(
            QueryBoundary,
            { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` },
            view.h(built.page.Refetched!, { id: 't1' }),
          ),
        ),
      );
      try {
        await until(() => expect(view.text()).toBe('first;hello'));
        const rendered = handles.renders;
        const outcome = await handles.refetch().then(
          () => 'resolved',
          (error: Error) => `rejected: ${error.message}`,
        );
        expect(outcome).toMatch(/^rejected: .*the comments of t1 failed/);
        // The page rendered with the failed answer in: what it shows then is what stays.
        await until(() => expect(handles.renders).toBeGreaterThan(rendered));
        expect(view.text()).toBe('first;hello');
        server.todos[0]!.comments = [{ id: 'c9', body: 'new' }];
        await handles.refetch();
        await until(() => expect(view.text()).toBe('first;new'));
        expect(handles.failed).toBe(0);
        expect(server.requests).toHaveLength(3);
      } finally {
        view.unmount();
      }
    },
    compileLimit(1),
  );
});

describe.each<Framework>(['react', 'preact'])(
  '<Later> compiled: a response in parts older than the answer on screen (%s)',
  (framework) => {
    let built: Awaited<ReturnType<typeof build>>;
    beforeAll(async () => {
      built = await build(framework, refetching, 'Superseded');
    }, compileLimit(1));

    it(
      'every payload of it is dropped: the newer answer stays, on screen and in the cache; mounting again sends nothing (QA11 #3)',
      async () => {
        const handles = built.page.handles as unknown as {
          refetch: () => Promise<void>;
          rename: (text: string) => Promise<unknown>;
          texts: string[];
        };
        const server = createDeferServer();
        const late = gate();
        // The refetch's response, computed when asked (text "first"), arrives after the mutation's re-ask.
        server.late = (request) => (request === 1 ? late.promise : undefined);
        const client = server.client(composeExchanges([cacheExchange, afterCacheExchange()]));
        const log = requestLog(client);
        const view = await viewOf(framework);
        const { Provider, QueryBoundary } = view.bindings;
        const tree = () =>
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'loading page', fallback: (error: Error) => `page failed: ${error.message}` },
              view.h(built.page.Refetched!, { id: 't1' }),
            ),
          );
        view.render(tree());
        try {
          await until(() => expect(view.text()).toBe('first;hello'));
          const refetched = handles.refetch().catch(() => {});
          await until(() => expect(server.requests).toHaveLength(2));
          await handles.rename('renamed');
          // The document cache asks the query again after the mutation: the newer answer, on screen.
          await until(() =>
            expect(server.requests.map((request) => request.operation)).toEqual([
              'Superseded_RefetchedQuery',
              'Superseded_RefetchedQuery',
              'Superseded_rename_renameTodoMutation',
              'Superseded_RefetchedQuery',
            ]),
          );
          // Its answer is in the cache, complete (the log has no line of its own for that request: QA11 #14).
          const artifact = JSON.parse(
            /const \$tactiql_Superseded_RefetchedQuery = (\{.*?\});/.exec(built.compiled)![1]!,
          );
          const cached = () => {
            const result = client.readQuery(toDocument(artifact), { id: 't1' }, { requestPolicy: 'cache-only' });
            return [
              (result?.data as { todo_ddac779b?: { text: string } } | undefined)?.todo_ddac779b?.text,
              !!result?.hasNext,
            ];
          };
          await until(() => expect(cached()).toEqual(['renamed', false]));
          await until(() => expect(view.text()).toBe('renamed;hello'));
          const rendered = handles.texts.length;
          late.release();
          await refetched;
          await until(() =>
            expect(log.lines.filter((line) => line.endsWith('[superseded]'))).toEqual([
              'query Superseded_RefetchedQuery (refetch) [superseded]',
            ]),
          );
          // Dropped from its first payload on (the log says so then), until its last: the last response in flight.
          await until(() => expect(log.parts.at(-1)).toBe('query Superseded_RefetchedQuery: complete'));
          expect(cached()).toEqual(['renamed', false]);
          expect(view.text()).toBe('renamed;hello');
          // Every render since: the newer answer's text.
          expect(handles.texts.slice(rendered).filter((text) => text !== 'renamed')).toEqual([]);
          // Left and mounted again: the cache's answer, nothing sent.
          const sent = server.requests.length;
          view.render('away');
          await until(() => expect(view.text()).toBe('away'));
          view.render(tree());
          await until(() => expect(view.text()).toBe('renamed;hello'));
          expect(server.requests).toHaveLength(sent);
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );
  },
);
