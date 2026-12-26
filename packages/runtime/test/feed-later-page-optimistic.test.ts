/**
 * An optimistic value on a feed's later page: an item there is assigned, its `assignee` written
 * where the page has null and its `checks` (objects without key fields) where the page has an
 * empty list. The runtime builds both to what the page selects (the pages operation's `nullable`
 * shapes): the data has nothing to copy them from. Four feeds, one per way later pages are asked:
 * a feed of the query root (`startPages((query, after) => query.todos(...))`), a feed under a
 * project asked by its key (`node(id:)`), and a feed under a board without key fields, asked by
 * the path its parent's query took, through an object (`board(name:)`) and through a union
 * (`pinned`, narrowed to the board). The written value shows at once on page two
 * and stays until the server's shows, with nothing from before in between; it is taken back when
 * the mutation fails; and it holds beside an `insert` into and a `remove` from the same feed
 * while all three run. Compiled by the compiler (compiled-project.ts), on urql's document cache
 * and on Graphcache, React and Preact.
 *
 * And with the pages operation's artifact as compilers before wrote it for a feed asked by key (no
 * `nullable`), the written value cannot show there: development says so, naming the query and the
 * path, instead of dropping the write without a word.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange as documentCache, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { build, scratch, viewOf, type Framework, withoutShapes } from './compiled-project.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = /* GraphQL */ `
  interface Node { id: ID! }
  type User implements Node { id: ID! name: String! }
  type Check { name: String! ok: Boolean! }
  type Todo implements Node { id: ID! text: String! assignee: User checks: [Check!]! }
  type PageInfo { endCursor: String hasNextPage: Boolean! }
  type TodoConnection { nodes: [Todo!]! pageInfo: PageInfo! }
  type Project implements Node { id: ID! name: String! todos(first: Int, after: String): TodoConnection! }
  type Board { name: String! todos(first: Int, after: String): TodoConnection! }
  union Pinned = Board | User
  type Query { node(id: ID!): Node todos(first: Int, after: String): TodoConnection! project(id: ID!): Project board(name: String!): Board pinned: Pinned }
  type Mutation { assign(todoId: ID!, userId: ID): Todo addTodo(text: String!): Todo deleteTodo(id: ID!): Todo }
`;

/** A row: its text, assignee and checks, and its calls (in `assigns`, by the todo's id). */
const row = `import { startMutation, type Todo } from './graphql';

export const assigns: Record<string, (user: { id: string; name: string } | null) => Promise<unknown>> = {};
/** What each row rendered, in order: a value that flashes between two shows here. */
export const seen: string[] = [];

export function Row({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  assigns[todo.id] = (user) => mutation.assign({ todoId: todo.id, userId: user?.id ?? null }, {
    // The review it asks for: a check the server adds too, with its own.
    optimistic: { id: todo.id, assignee: user ? { id: user.id, name: user.name } : null, checks: [...todo.checks.map((check) => ({ name: check.name, ok: check.ok })), { name: 'review', ok: false }] },
  });
  const text = \`\${todo.text}:\${todo.assignee?.name ?? '-'}:\${todo.checks.map((check) => check.name).join('+') || '-'}\`;
  seen.push(text);
  return <li>{text};</li>;
}
`;

/** The list of a feed and its calls: `more`, an insert at its end and a remove from it. */
const list = (
  props: string,
  start: string,
) => `import { startMutation, startPages, temporaryId${props ? `, type ${props}` : ''} } from './graphql';
import { Row } from './Row';

export const calls: { more?: () => Promise<unknown>; add?: (text: string) => Promise<unknown>; remove?: (id: string) => Promise<unknown> } = {};

export function Todos(${props ? `{ parent }: { parent: ${props} }` : ''}) {
  const mutation = startMutation();
  const feed = startPages(
    ${start},
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const todos = feed.pages.flatMap((page) => page.nodes);
  calls.more = () => feed.loadMore();
  calls.add = (text) => mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text, assignee: null, checks: [] }, at: 'end' } });
  calls.remove = (id) => mutation.deleteTodo({ id }, { remove: { from: feed, value: todos.find((todo) => todo.id === id)! } });
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`;

const exported = `export { graphcache } from './graphql.cache';
export { assigns, seen } from './Row';
export { calls } from './Todos';
`;

/** The three feeds, by how their later pages are asked. */
const feeds = {
  root: {
    'Todos.tsx': list('', '(query, after: string | null = null) => query.todos({ first: 1, after })'),
    'Page.tsx': `import { Todos } from './Todos';
${exported}
export function Page() {
  return <Todos />;
}
`,
  },
  key: {
    'Todos.tsx': list(
      'Project',
      'parent,\n    (project, after: string | null = null) => project.todos({ first: 1, after })',
    ),
    'Page.tsx': `import { startQuery } from './graphql';
import { Todos } from './Todos';
${exported}
export function Page() {
  const project = startQuery().project({ id: 'p1' });
  return project ? <Todos parent={project} /> : null;
}
`,
  },
  path: {
    'Todos.tsx': list('Board', 'parent,\n    (board, after: string | null = null) => board.todos({ first: 1, after })'),
    'Page.tsx': `import { startQuery } from './graphql';
import { Todos } from './Todos';
${exported}
export function Page() {
  const board = startQuery().board({ name: 'main' });
  return board ? <Todos parent={board} /> : null;
}
`,
  },
  union: {
    'Todos.tsx': list('Board', 'parent,\n    (board, after: string | null = null) => board.todos({ first: 1, after })'),
    'Page.tsx': `import { startQuery } from './graphql';
import { Todos } from './Todos';
${exported}
export function Page() {
  const pinned = startQuery().pinned;
  return pinned?.__typename === 'Board' ? <Todos parent={pinned} /> : null;
}
`,
  },
} as const;
type Feed = keyof typeof feeds;

/**
 * The server: two todos, unassigned, one per page, and Ann (whose full name only the server
 * knows: the written value says "Ann"). Every request by operation; while `hold` names an
 * operation, its requests wait until `release()` lets the oldest go; `fail` names the ones that
 * answer with an error.
 */
function createServer() {
  const schema = buildSchema(sdl);
  const users = { u1: { __typename: 'User', id: 'u1', name: 'Ann Lee' } };
  const todos = [
    { id: 'a1', text: 'First', assignee: null as string | null, checks: [] as { name: string; ok: boolean }[] },
    { id: 'a2', text: 'Second', assignee: null as string | null, checks: [] as { name: string; ok: boolean }[] },
  ];
  let made = 2;
  const todo = (each: (typeof todos)[number]) => ({
    __typename: 'Todo',
    id: each.id,
    text: each.text,
    assignee: each.assignee ? users[each.assignee as 'u1'] : null,
    checks: each.checks.map((check) => ({ __typename: 'Check', ...check })),
  });
  const pages = ({ first, after }: { first?: number; after?: string | null }) => {
    const start = after ? Number(after) : 0;
    const nodes = todos.slice(start, start + (first ?? todos.length)).map(todo);
    return {
      nodes,
      pageInfo: { endCursor: String(start + nodes.length), hasNextPage: start + nodes.length < todos.length },
    };
  };
  const project = { __typename: 'Project', id: 'p1', name: 'Project', todos: pages };
  const rootValue = {
    node: ({ id }: { id: string }) =>
      id === 'p1'
        ? project
        : id in users
          ? users[id as 'u1']
          : todos.some((each) => each.id === id)
            ? todo(todos.find((each) => each.id === id)!)
            : null,
    todos: pages,
    project: ({ id }: { id: string }) => (id === 'p1' ? project : null),
    board: ({ name }: { name: string }) => ({ __typename: 'Board', name, todos: pages }),
    pinned: () => ({ __typename: 'Board', name: 'main', todos: pages }),
    assign: ({ todoId, userId }: { todoId: string; userId?: string | null }) => {
      const each = todos.find((candidate) => candidate.id === todoId)!;
      each.assignee = userId ?? null;
      // The review asked for, and the build the server starts with it.
      each.checks = [...each.checks, { name: 'review', ok: false }, { name: 'build', ok: true }];
      return todo(each);
    },
    addTodo: ({ text }: { text: string }) => {
      const each = { id: `a${++made}`, text, assignee: null, checks: [] };
      todos.push(each);
      return todo(each);
    },
    deleteTodo: ({ id }: { id: string }) => {
      const index = todos.findIndex((each) => each.id === id);
      return index < 0 ? null : todo(todos.splice(index, 1)[0]!);
    },
  };
  const waiting: (() => void)[] = [];
  const server = {
    requests: [] as string[],
    hold: [] as string[],
    fail: [] as string[],
    release: () => waiting.shift()?.(),
    waiting: () => waiting.length,
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(body.operationName);
      if (server.hold.some((end) => body.operationName.endsWith(end)))
        await new Promise<void>((resume) => waiting.push(resume));
      if (server.fail.some((end) => body.operationName.endsWith(end)))
        return Response.json({ data: null, errors: [{ message: 'not allowed' }] });
      const result = await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables });
      if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join('\n'));
      return Response.json(JSON.parse(JSON.stringify(result)));
    },
  };
  return server;
}

const caches = ['document cache', 'Graphcache'] as const;

async function mount(framework: Framework, exports: Record<string, any>, cache: (typeof caches)[number]) {
  const server = createServer();
  const exchange = cache === 'Graphcache' ? graphcache({ ...exports.graphcache, logger: () => {} }) : documentCache;
  const client = new Client({
    url: 'http://127.0.0.1:9/graphql',
    exchanges: [exchange, afterCacheExchange(), fetchExchange],
    fetch: server.fetch as never,
    preferGetMethod: false,
  });
  const log = requestLog(client);
  const view = await viewOf(framework, window as never);
  const { Provider, QueryBoundary } = view.bindings;
  view.render(
    view.h(
      Provider,
      { value: client },
      view.h(
        QueryBoundary,
        { pending: 'loading;', fallback: (error: Error) => `failed: ${error.message};` },
        view.h(exports.Page, {}),
      ),
    ),
  );
  // Every request the log has seen answered but those the server holds, and nothing more on its way a moment later.
  const open = () => log.filter((entry) => !entry.outcome).length - server.waiting();
  const settled = async () => {
    await until(() => expect(open(), JSON.stringify(log, null, 1)).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 30));
    await until(() => expect(open(), JSON.stringify(log, null, 1)).toBe(0));
  };
  const stop = () => {
    server.hold = [];
    while (server.waiting()) server.release();
    log.stop();
    view.unmount();
  };
  return { server, log, view, settled, stop };
}

/** What a row rendered since `from`, each change once: a value that flashes shows here. */
const rendered = (seen: readonly string[], text: string, from = 0) =>
  seen
    .slice(from)
    .filter((each) => each.startsWith(`${text}:`))
    .filter((each, index, all) => each !== all[index - 1]);

// Once per process: development says it once per query and path, whichever view library shows it.
describe('a pages operation without shapes, on React and the document cache', () => {
  it(
    "without the pages operation's shapes, a value written over null and into an empty list on page two does not show, and development says where",
    async () => {
      const files = { 'Row.tsx': row, ...feeds.key };
      const { exports } = await build(
        'feed-later-unshaped',
        'react',
        sdl,
        files,
        'Page.tsx',
        { graphcache: true, keys: { Board: null, Check: null } },
        [],
        undefined,
        (file, code) => (file === 'Todos.tsx' ? withoutShapes(code) : code),
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { server, view, settled, stop } = await mount('react', exports, 'document cache');
      try {
        await until(() => expect(view.text()).toBe('First:-:-;'));
        await settled();
        await exports.calls.more();
        await until(() => expect(view.text()).toBe('First:-:-;Second:-:-;'));
        await settled();
        server.hold = ['Mutation'];
        const assigning = exports.assigns.a2({ id: 'u1', name: 'Ann' });
        await until(() => expect(server.waiting()).toBe(1));
        // Page one shows the written values (its shapes are the parent query's); page two cannot.
        expect(view.text()).toBe('First:-:-;Second:-:-;');
        const said = warn.mock.calls
          .map(([message]) => String(message))
          .filter((message) => message.includes('is not shown at'));
        expect(
          said
            .map((message) =>
              /not shown at (\S+) in (\S+):/
                .exec(message)
                ?.slice(1)
                .join(' in ')
                .replace(/_[0-9a-f]{8}/g, ''),
            )
            .sort(),
        ).toEqual([
          'node.todos.nodes.assignee in Todos_feedPagesQuery',
          'node.todos.nodes.checks in Todos_feedPagesQuery',
        ]);
        server.release();
        await assigning;
        await settled();
        await until(() => expect(view.text()).toBe('First:-:-;Second:Ann Lee:review+build;'));
      } finally {
        warn.mockRestore();
        stop();
      }
    },
    compileLimit(3),
  );
});

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const projects = new Map<Feed, Promise<Awaited<ReturnType<typeof build>>>>();
  const project = (feed: Feed) => {
    let built = projects.get(feed);
    if (!built)
      projects.set(
        feed,
        (built = build(`feed-later-${feed}`, framework, sdl, { 'Row.tsx': row, ...feeds[feed] }, 'Page.tsx', {
          graphcache: true,
          keys: { Board: null, Check: null },
        })),
      );
    return built;
  };

  describe.each(caches)('%s', (cache) => {
    /** Mounted with both pages shown. */
    const twoPages = async (feed: Feed) => {
      const { exports } = await project(feed);
      const mounted = await mount(framework, exports, cache);
      await until(() => expect(mounted.view.text()).toBe('First:-:-;'));
      await mounted.settled();
      await exports.calls.more();
      await until(() => expect(mounted.view.text()).toBe('First:-:-;Second:-:-;'));
      await mounted.settled();
      return { exports, ...mounted };
    };

    it.each(['root', 'key', 'path', 'union'] as const)(
      "a feed asked by its %s: an assignee written where page two has null, and checks where it has none, show at once, then the server's",
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await twoPages(feed);
        try {
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          const assigning = exports.assigns.a2({ id: 'u1', name: 'Ann' });
          await until(() => expect(server.waiting()).toBe(1));
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-;Second:Ann:review;'));
          server.release();
          await assigning;
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-;Second:Ann Lee:review+build;'),
          );
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual([
            'Second:Ann:review',
            'Second:Ann Lee:review+build',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each(['root', 'key', 'path', 'union'] as const)(
      'a feed asked by its %s: the written assignee and checks are taken back when the mutation fails',
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await twoPages(feed);
        try {
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          server.fail = ['assignMutation'];
          const assigning = exports.assigns.a2({ id: 'u1', name: 'Ann' });
          await until(() => expect(server.waiting()).toBe(1));
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-;Second:Ann:review;'));
          server.release();
          await assigning.catch(() => undefined);
          await settled();
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-;Second:-:-;'));
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual([
            'Second:Ann:review',
            'Second:-:-',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each(['root', 'key', 'path', 'union'] as const)(
      'a feed asked by its %s: the written assignee and checks hold beside an insert into and a remove from the feed while all three run',
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await twoPages(feed);
        try {
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          const assigning = exports.assigns.a2({ id: 'u1', name: 'Ann' });
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-;Second:Ann:review;'));
          const adding = exports.calls.add('Third');
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-;Second:Ann:review;Third:-:-;'),
          );
          const removing = exports.calls.remove('a1');
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe('Second:Ann:review;Third:-:-;'));
          await until(() => expect(server.waiting()).toBe(3));
          server.hold = [];
          while (server.waiting()) server.release();
          await Promise.all([assigning, adding, removing]);
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('Second:Ann Lee:review+build;Third:-:-;'),
          );
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual([
            'Second:Ann:review',
            'Second:Ann Lee:review+build',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );
  });
});
