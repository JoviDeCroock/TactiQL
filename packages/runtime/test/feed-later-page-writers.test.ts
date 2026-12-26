/**
 * What else writes to a feed's later pages, beside an optimistic value
 * (feed-later-page-optimistic.test.ts): an `insert` into a list of an item on page two that is
 * still empty, a `remove` from a list of an item on page three and of that item from the feed, a
 * subscription's event that carries page two's item, and `api.accept` of a server function's
 * result for it. The event and the accepted result write an assignee where page two has null and
 * checks where it has an empty list: the runtime builds them to what the page selects. Four feeds,
 * one per way later pages are asked: the query root, a project by key (`node(id:)`), a board
 * without key fields by its path, and the same board through a union. Each shows the write on
 * the later page at once, with nothing from before in between. Compiled by the compiler
 * (compiled-project.ts), on urql's document cache and on Graphcache, React and Preact.
 */
import { rmSync } from 'node:fs';
import {
  Client,
  cacheExchange as documentCache,
  fetchExchange,
  subscriptionExchange,
  type ExecutionResult,
} from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { eventLines, type LinkedOperation } from '../../compiler/src/index.ts';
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
  type User implements Node { id: ID! name: String! avatar(size: Int): String }
  type Check { name: String! ok: Boolean! }
  type Tag implements Node { id: ID! name: String! }
  type Todo implements Node { id: ID! text: String! assignee: User checks: [Check!]! tags: [Tag!]! }
  type PageInfo { endCursor: String hasNextPage: Boolean! }
  type TodoConnection { nodes: [Todo!]! pageInfo: PageInfo! }
  type Project implements Node { id: ID! name: String! todos(first: Int, after: String): TodoConnection! }
  type Board { name: String! todos(first: Int, after: String): TodoConnection! }
  union Pinned = Board | User
  type Query { node(id: ID!): Node todos(first: Int, after: String): TodoConnection! project(id: ID!): Project board(name: String!): Board pinned: Pinned }
  type Mutation { tag(todoId: ID!, name: String!): Tag untag(todoId: ID!, tagId: ID!): Todo deleteTodo(id: ID!): Todo }
  type Subscription { todoChanged: Todo! todoMoved: Todo! }
`;

/** A row: its text, assignee, checks and tags, and its calls (in `rows`, by the todo's id). */
const row = `import { startMutation, temporaryId, type Todo } from './graphql';

export const rows: Record<string, { tag: (name: string) => Promise<unknown>; untag: (id: string) => Promise<unknown> }> = {};
/** What each row rendered, in order: a value that flashes between two shows here. */
export const seen: string[] = [];

export function Row({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  rows[todo.id] = {
    tag: (name) => mutation.tag({ todoId: todo.id, name }, { insert: { into: todo.tags, value: { id: temporaryId(), name }, at: 'end' } }),
    untag: (id) => mutation.untag({ todoId: todo.id, tagId: id }, { remove: { from: todo.tags, value: todo.tags.find((tag) => tag.id === id)! } }),
  };
  const text = [todo.text, todo.assignee?.name ?? '-', todo.checks.map((check) => check.name).join('+') || '-', todo.tags.map((tag) => tag.name).join('+') || '-'].join(':');
  seen.push(text);
  return <li>{text};</li>;
}
`;

/** The list of a feed, the events it takes, and its calls: `more` and a remove from it. */
const list = (
  props: string,
  start: string,
) => `import { startMutation, startPages, startSubscription${props ? `, type ${props}` : ''} } from './graphql';
import { Row } from './Row';

export const calls: { more?: () => Promise<unknown>; remove?: (id: string) => Promise<unknown> } = {};
/** The latest event as the list reads it: what makes the event carry the todo's assignee and checks. */
export const events: string[] = [];

export function Todos(${props ? `{ parent }: { parent: ${props} }` : ''}) {
  const mutation = startMutation();
  const feed = startPages(
    ${start},
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  // Each event's todo patches what is on screen.
  const subscription = startSubscription();
  const latest = subscription.todoChanged();
  // An event whose data the code reads nothing of: it carries what the screen reads of the todo.
  subscription.todoMoved();
  if (latest) events.push([latest.text, latest.assignee?.name ?? '-', latest.checks.map((check) => check.name).join('+')].join(':'));
  const todos = feed.pages.flatMap((page) => page.nodes);
  calls.more = () => feed.loadMore();
  calls.remove = (id) => mutation.deleteTodo({ id }, { remove: { from: feed, value: todos.find((todo) => todo.id === id)! } });
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`;

const exported = `export { connect } from './graphql';
export { graphcache } from './graphql.cache';
export { rows, seen } from './Row';
export { calls, events } from './Todos';
`;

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
 * The server: three todos, one per page; the third has a tag. Every request by operation; while
 * `hold` names an operation, its requests wait until `release()` lets the oldest go. `emit` sends
 * an event of `todoChanged` to every subscriber, as the subscription's document selects it.
 */
function createServer() {
  const schema = buildSchema(sdl);
  const users = {
    u1: { __typename: 'User', id: 'u1', name: 'Ann Lee', avatar: ({ size }: { size?: number }) => `a${size}` },
  };
  type Row = {
    id: string;
    text: string;
    assignee: string | null;
    checks: { name: string; ok: boolean }[];
    tags: { id: string; name: string }[];
  };
  const todos: Row[] = [
    { id: 'a1', text: 'First', assignee: null, checks: [], tags: [] },
    { id: 'a2', text: 'Second', assignee: null, checks: [], tags: [] },
    { id: 'a3', text: 'Third', assignee: null, checks: [], tags: [{ id: 't1', name: 'old' }] },
  ];
  let made = 1;
  const todo = (each: Row) => ({
    __typename: 'Todo',
    id: each.id,
    text: each.text,
    assignee: each.assignee ? users[each.assignee as 'u1'] : null,
    checks: each.checks.map((check) => ({ __typename: 'Check', ...check })),
    tags: each.tags.map((tag) => ({ __typename: 'Tag', ...tag })),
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
  const find = (id: string) => todos.find((each) => each.id === id)!;
  const rootValue = {
    node: ({ id }: { id: string }) =>
      id === 'p1'
        ? project
        : id in users
          ? users[id as 'u1']
          : todos.some((each) => each.id === id)
            ? todo(find(id))
            : null,
    todos: pages,
    project: ({ id }: { id: string }) => (id === 'p1' ? project : null),
    board: ({ name }: { name: string }) => ({ __typename: 'Board', name, todos: pages }),
    pinned: () => ({ __typename: 'Board', name: 'main', todos: pages }),
    tag: ({ todoId, name }: { todoId: string; name: string }) => {
      const tag = { id: `t${++made}`, name };
      find(todoId).tags.push(tag);
      return { __typename: 'Tag', ...tag };
    },
    untag: ({ todoId, tagId }: { todoId: string; tagId: string }) => {
      const each = find(todoId);
      each.tags = each.tags.filter((tag) => tag.id !== tagId);
      return todo(each);
    },
    deleteTodo: ({ id }: { id: string }) => {
      const index = todos.findIndex((each) => each.id === id);
      return index < 0 ? null : todo(todos.splice(index, 1)[0]!);
    },
  };
  const waiting: (() => void)[] = [];
  const subscribers = new Set<{
    query: string;
    variables: Record<string, unknown> | undefined;
    next: (result: ExecutionResult) => void;
  }>();
  const server = {
    requests: [] as string[],
    hold: [] as string[],
    release: () => waiting.shift()?.(),
    waiting: () => waiting.length,
    /** Changes a todo on the server (as `change` says) and sends it as an event of `field` to its subscribers. */
    emit: async (id: string, change: (row: Row) => void, field: 'todoChanged' | 'todoMoved' = 'todoChanged') => {
      change(find(id));
      for (const subscriber of subscribers) {
        const document = parse(subscriber.query);
        const operation = document.definitions[0];
        const root = operation?.kind === 'OperationDefinition' ? operation.selectionSet.selections[0] : undefined;
        if (root?.kind !== 'Field' || root.name.value !== field) continue;
        const result = await execute({
          schema,
          document,
          rootValue: { [field]: todo(find(id)) },
          variableValues: subscriber.variables,
        });
        subscriber.next(JSON.parse(JSON.stringify(result)) as ExecutionResult);
      }
    },
    subscribers: () => subscribers.size,
    forwardSubscription: (request: { query?: string; variables?: Record<string, unknown> }) => ({
      subscribe: (sink: { next: (result: ExecutionResult) => void }) => {
        const subscriber = {
          query: request.query ?? '',
          variables: request.variables,
          next: (result: ExecutionResult) => sink.next(result),
        };
        subscribers.add(subscriber);
        return { unsubscribe: () => void subscribers.delete(subscriber) };
      },
    }),
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(body.operationName);
      if (server.hold.some((end) => body.operationName.endsWith(end)))
        await new Promise<void>((resume) => waiting.push(resume));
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
    exchanges: [
      exchange,
      afterCacheExchange(),
      subscriptionExchange({ forwardSubscription: server.forwardSubscription as never }),
      fetchExchange,
    ],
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
  const open = () => log.filter((entry) => entry.kind !== 'subscription' && !entry.outcome).length - server.waiting();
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
  return { client, server, log, view, settled, stop };
}

/** What a row rendered since `from`, each change once: a value that flashes shows here. */
const rendered = (seen: readonly string[], text: string, from = 0) => {
  const before = seen.slice(0, from).findLast((each) => each.startsWith(`${text}:`));
  return seen
    .slice(from)
    .filter((each) => each.startsWith(`${text}:`))
    .filter((each, index, all) => each !== (index ? all[index - 1] : before));
};

const three = 'First:-:-:-;Second:-:-:-;Third:-:-:old;';

// Once per process, on React and the document cache: what development says is the same on each.
describe('a pages operation without shapes', () => {
  it(
    'an insert into an empty list of page two does not show, and development says the query has no shape of its items, and where it looked',
    async () => {
      const files = { 'Row.tsx': row, ...feeds.key };
      const { exports } = await build(
        'feed-writers-unshaped',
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
        await until(() => expect(view.text()).toBe('First:-:-:-;'));
        await settled();
        await exports.calls.more();
        await until(() => expect(view.text()).toBe('First:-:-:-;Second:-:-:-;'));
        await settled();
        server.hold = ['Mutation'];
        const tagging = exports.rows.a2.tag('urgent');
        await until(() => expect(server.waiting()).toBe(1));
        expect(view.text()).toBe('First:-:-:-;Second:-:-:-;');
        const said = warn.mock.calls
          .map(([message]) => String(message).replace(/_[0-9a-f]{8}/g, ''))
          .filter((message) => message.includes('inserts is shown in no list'));
        expect(said).toEqual([
          'tactiql: the object Row_tag_tagMutation inserts is shown in no list: the list is empty and the query has no shape of its items ' +
            'under "node.todos.nodes.tags" to build the object to. This is a bug in tactiql: please report it with the query.',
        ]);
        server.release();
        await tagging;
        await settled();
        await until(() => expect(view.text()).toBe('First:-:-:-;Second:-:-:urgent;'));
      } finally {
        warn.mockRestore();
        stop();
      }
    },
    compileLimit(3),
  );
});

// Once per process, on React and the document cache: development says each once.
describe('what an event or api.accept cannot write, said in development', () => {
  it(
    'an event that moves a link to a user it cannot bring the avatar of keeps the former value; print and development say so, with refetch',
    async () => {
      // The row reads the assignee's avatar, a field with arguments: no event can carry it for every query.
      const withAvatar = row.replace(
        "todo.tags.map((tag) => tag.name).join('+') || '-'].join(':');",
        "todo.tags.map((tag) => tag.name).join('+') || '-', todo.assignee?.avatar({ size: 32 }) ?? '-'].join(':');",
      );
      expect(withAvatar).not.toBe(row);
      let moved: LinkedOperation | undefined;
      const { exports } = await build(
        'feed-writers-avatar',
        'react',
        sdl,
        { 'Row.tsx': withAvatar, ...feeds.root },
        'Page.tsx',
        { graphcache: true, keys: { Board: null, Check: null } },
        [],
        (compiler) =>
          (moved = compiler.check().operations.find((operation) => operation.name === 'Todos_todoMovedSubscription')),
      );
      expect(moved?.unbrought).toEqual(['Todo.tags', 'User.avatar']);
      expect(eventLines('todoMoved', moved!)).toEqual([
        '# a todoMoved event cannot bring what queries read of: Todo.tags, User.avatar; a screen that shows it keeps the former value where an event changes it ' +
          "(development warns where an event moves a link): refetch: ['Todo', 'User'] asks the queries that hold one",
      ]);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { server, view, settled, stop } = await mount('react', exports, 'document cache');
      try {
        await until(() => expect(view.text()).toBe('First:-:-:-:-;'));
        await settled();
        await until(() => expect(server.subscribers()).toBe(2));
        await server.emit(
          'a1',
          (todo) => {
            todo.assignee = 'u1';
          },
          'todoMoved',
        );
        const said = () =>
          warn.mock.calls
            .map(([message]) => String(message).replace(/_[0-9a-f]{8}/g, ''))
            .filter((message) => message.includes('an event of'));
        await until(() =>
          expect(said()).toEqual([
            'tactiql: an event of Todos_todoMovedSubscription moves todos.nodes.assignee to a User without its avatar, which a mounted query reads there: the screen keeps ' +
              "the former value, and an event asks nothing again. Give the subscription refetch: ['User'] to ask the queries that hold a User on each event.",
          ]),
        );
        await settled();
        await until(() => expect(view.text()).toBe('First:-:-:-:-;'));
      } finally {
        warn.mockRestore();
        stop();
      }
    },
    compileLimit(3),
  );

  it(
    'api.accept of a list of objects with key fields on page one writes nothing of it, and development says so once, naming refetch',
    async () => {
      const { exports } = await build(
        'feed-writers-accept',
        'react',
        sdl,
        { 'Row.tsx': row, ...feeds.root },
        'Page.tsx',
        { graphcache: true, keys: { Board: null, Check: null } },
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { client, view, settled, stop } = await mount('react', exports, 'document cache');
      try {
        await until(() => expect(view.text()).toBe('First:-:-:-;'));
        await settled();
        const accepted = { __typename: 'Todo', id: 'a1', tags: [{ __typename: 'Tag', id: 't1', name: 'old' }] };
        exports.connect(client).accept(accepted);
        exports.connect(client).accept(accepted);
        await settled();
        await until(() => expect(view.text()).toBe('First:-:-:-;'));
        expect(
          warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('api.accept')),
        ).toEqual([
          "tactiql: api.accept writes no list of objects with key fields (Todo.tags): a screen that shows it keeps its list. Pass { refetch: ['Todo'] } to ask the queries that hold a Todo again.",
        ]);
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
        (built = build(`feed-writers-${feed}`, framework, sdl, { 'Row.tsx': row, ...feeds[feed] }, 'Page.tsx', {
          graphcache: true,
          keys: { Board: null, Check: null },
        })),
      );
    return built;
  };

  describe.each(caches)('%s', (cache) => {
    /** Mounted with the three pages shown. */
    const threePages = async (feed: Feed) => {
      const { exports } = await project(feed);
      const mounted = await mount(framework, exports, cache);
      await until(() => expect(mounted.view.text()).toBe('First:-:-:-;'));
      await mounted.settled();
      await exports.calls.more();
      await until(() => expect(mounted.view.text()).toBe('First:-:-:-;Second:-:-:-;'));
      await mounted.settled();
      await exports.calls.more();
      await until(() => expect(mounted.view.text()).toBe(three));
      await mounted.settled();
      return { exports, ...mounted };
    };

    it.each(['root', 'key', 'path', 'union'] as const)(
      "a feed asked by its %s: an insert into a list of an item on page two that is still empty shows at once, then the server's",
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await threePages(feed);
        try {
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          const tagging = exports.rows.a2.tag('urgent');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:-:-:urgent;Third:-:-:old;');
          server.release();
          await tagging;
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:-:-:urgent;Third:-:-:old;'),
          );
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual(['Second:-:-:urgent']);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each(['root', 'key', 'path', 'union'] as const)(
      'a feed asked by its %s: a remove from a list of an item on page three, and of that item from the feed, show at once',
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await threePages(feed);
        try {
          const from = exports.seen.length;
          server.hold = ['Mutation'];
          const untagging = exports.rows.a3.untag('t1');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:-:-:-;Third:-:-:-;');
          server.release();
          await untagging;
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:-:-:-;Third:-:-:-;'),
          );
          expect(rendered(exports.seen, 'Third', from), JSON.stringify(log, null, 1)).toEqual(['Third:-:-:-']);
          const removing = exports.calls.remove('a3');
          await until(() => expect(server.waiting()).toBe(1));
          expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:-:-:-;');
          server.release();
          await removing;
          await settled();
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:-:-:-;'));
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each(['root', 'key', 'path', 'union'] as const)(
      "a feed asked by its %s: an event that carries page two's item writes its assignee over null and its checks into an empty list",
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await threePages(feed);
        try {
          await until(() => expect(server.subscribers()).toBe(2));
          const from = exports.seen.length;
          await server.emit('a2', (todo) => {
            todo.assignee = 'u1';
            todo.checks = [{ name: 'review', ok: false }];
          });
          await until(() => expect(exports.events.at(-1)).toBe('Second:Ann Lee:review'));
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe(
              'First:-:-:-;Second:Ann Lee:review:-;Third:-:-:old;',
            ),
          );
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe(
              'First:-:-:-;Second:Ann Lee:review:-;Third:-:-:old;',
            ),
          );
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual([
            'Second:Ann Lee:review:-',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it(
      "an event that carries page one's item writes its checks into an empty list there too: the rule is not one of later pages",
      async () => {
        const { exports, server, log, view, settled, stop } = await threePages('root');
        try {
          await until(() => expect(server.subscribers()).toBe(2));
          const from = exports.seen.length;
          await server.emit('a1', (todo) => {
            todo.checks = [{ name: 'review', ok: false }];
          });
          await until(() => expect(exports.events.at(-1)).toBe('First:-:review'));
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:review:-;Second:-:-:-;Third:-:-:old;'),
          );
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:review:-;Second:-:-:-;Third:-:-:old;'),
          );
          expect(rendered(exports.seen, 'First', from), JSON.stringify(log, null, 1)).toEqual(['First:-:review:-']);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each(['root', 'key', 'path', 'union'] as const)(
      "a feed asked by its %s: an event whose data the code reads nothing of brings what the screen reads of the user it moves page two's assignee to",
      async (feed) => {
        const { exports, server, log, view, settled, stop } = await threePages(feed);
        try {
          await until(() => expect(server.subscribers()).toBe(2));
          const from = exports.seen.length;
          await server.emit(
            'a2',
            (todo) => {
              todo.assignee = 'u1';
            },
            'todoMoved',
          );
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:Ann Lee:-:-;Third:-:-:old;'),
          );
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:-:-:-;Second:Ann Lee:-:-;Third:-:-:old;'),
          );
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual(['Second:Ann Lee:-:-']);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it(
      "an event whose data the code reads nothing of brings what the screen reads of the user it moves page one's assignee to: the rule is not one of later pages",
      async () => {
        const { exports, server, log, view, settled, stop } = await threePages('root');
        try {
          await until(() => expect(server.subscribers()).toBe(2));
          const from = exports.seen.length;
          await server.emit(
            'a1',
            (todo) => {
              todo.assignee = 'u1';
            },
            'todoMoved',
          );
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe('First:Ann Lee:-:-;Second:-:-:-;Third:-:-:old;'),
          );
          await settled();
          await until(() =>
            expect(rendered(exports.seen, 'First', from), JSON.stringify(log, null, 1)).toEqual(['First:Ann Lee:-:-']),
          );
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );

    it.each(['root', 'key', 'path', 'union'] as const)(
      "a feed asked by its %s: api.accept of a server function's result for page two's item writes its assignee over null and its checks into an empty list",
      async (feed) => {
        const { exports, client, log, view, settled, stop } = await threePages(feed);
        try {
          const from = exports.seen.length;
          // What a server function returned for the todo, as `getApi().mutation...` gives it.
          exports.connect(client).accept({
            __typename: 'Todo',
            id: 'a2',
            text: 'Second',
            assignee: { __typename: 'User', id: 'u1', name: 'Ann Lee' },
            checks: [{ __typename: 'Check', name: 'review', ok: false }],
          });
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe(
              'First:-:-:-;Second:Ann Lee:review:-;Third:-:-:old;',
            ),
          );
          await settled();
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe(
              'First:-:-:-;Second:Ann Lee:review:-;Third:-:-:old;',
            ),
          );
          expect(rendered(exports.seen, 'Second', from), JSON.stringify(log, null, 1)).toEqual([
            'Second:Ann Lee:review:-',
          ]);
        } finally {
          stop();
        }
      },
      compileLimit(3),
    );
  });
});
