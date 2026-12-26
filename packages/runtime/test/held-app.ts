/**
 * A compiled todos app over graphql-js whose answers the test lets go of: every mutation waits until the test answers
 * it (`answer`), queries whose name matches `holdQueries` wait too (`answerQuery`), and subscriptions are streams the
 * test feeds (`emit`). Each request the server saw is in `requests`, with its variables in `sent`. Mounted on React or
 * Preact, with urql's document cache or `normalizedCache()`: `mount(cache, screens)`.
 */
import { cacheExchange as documentCache, Client, fetchExchange, subscriptionExchange } from '@urql/core';
import { Window } from 'happy-dom';
import { buildSchema, graphql } from 'graphql';
import { expect } from 'vitest';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { until } from './scenarios.ts';
import { build, viewOf, type Framework } from './compiled-project.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

export const sdl = `
type Query {
  todos(tag: String!): [Todo!]!
  feed(tag: String!, offset: Int!, limit: Int!): [Todo!]!
  conn(tag: String!, first: Int!, after: String): TodoConnection!
}
type TodoConnection { edges: [TodoEdge!]! pageInfo: PageInfo! }
type TodoEdge { cursor: String! node: Todo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Todo { id: ID! text: String! done: Boolean! }
type Mutation {
  addTodo(tag: String!, text: String!): Todo!
  renameTodo(id: ID!, text: String!): Todo!
  removeTodo(id: ID!): Boolean!
}
type Subscription {
  todoAdded(tag: String!): Todo!
  todoChanged(tag: String!): Todo!
  todoRemoved(tag: String!): ID!
}
`;

const row = (marker: string, list: string) =>
  `<p>${marker}[{${list}.map((todo) => todo.text + (todo.done ? '+' : '-')).join(',')}]</p>`;

export const files: Record<string, string> = {
  'List.tsx': `import { refetch, startMutation, startQuery, temporaryId } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export function Screen() {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ tag: 'a' });
  const at = (id: string) => todos.find((todo) => todo.id === id)!;
  handles.refetch = async () => refetch(query);
  handles.idOf = async (i: number) => todos[i]!.id;
  handles.add = (text: string) => mutation.addTodo({ tag: 'a', text }, { insert: { into: query.todos({ tag: 'a' }), value: { id: temporaryId(), text, done: false } }, refetch: false });
  handles.remove = (id: string) => mutation.removeTodo({ id }, { remove: at(id), refetch: false });
  handles.rename = (id: string, text: string) => mutation.renameTodo({ id, text }, { optimistic: { id, text }, refetch: false });
  // No optimistic value: the result's text (read here, so the result selects it) is what changes.
  handles.renameQuiet = async (id: string, text: string) => (await mutation.renameTodo({ id, text }, { refetch: false })).text;
  return ${row('L', 'todos')};
}
`,
  'Live.tsx': `import { startQuery, startSubscription } from './graphql';
export function Screen() {
  const query = startQuery();
  const subscription = startSubscription();
  subscription.todoAdded({ tag: 'a' }, { insert: { into: query.todos({ tag: 'a' }) } });
  subscription.todoChanged({ tag: 'a' }, { insert: { into: query.todos({ tag: 'a' }) } });
  subscription.todoRemoved({ tag: 'a' }, { remove: 'Todo' });
  return <p>E[{query.todos({ tag: 'a' }).length}]</p>;
}
`,
  'Feed.tsx': `import { startMutation, startPages, temporaryId } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export function Screen() {
  const mutation = startMutation();
  const feed = startPages(
    (query, offset = 0) => query.feed({ tag: 'f', offset, limit: 2 }),
    (page, offset) => (page.length === 2 ? offset + 2 : null),
  );
  const rows = feed.pages.flat();
  handles.loadMore = () => feed.loadMore();
  handles.add = (text: string) => mutation.addTodo({ tag: 'f', text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false } }, refetch: false });
  handles.addRefetch = (text: string) => mutation.addTodo({ tag: 'f', text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false } } });
  handles.addEnd = (text: string) => mutation.addTodo({ tag: 'f', text }, { insert: { into: feed, value: { id: temporaryId(), text, done: false }, at: 'end' }, refetch: false });
  handles.remove = (id: string) => mutation.removeTodo({ id }, { remove: rows.find((todo) => todo.id === id)!, refetch: false });
  handles.removeFrom = (id: string) => mutation.removeTodo({ id }, { remove: { from: feed, value: rows.find((todo) => todo.id === id)! }, refetch: false });
  return <p>F[{rows.map((todo) => todo.text).join(',')}]{feed.hasMore ? 'more' : 'end'}{feed.loading ? ' loading' : ''}{feed.error ? ' error ' + feed.error.message : ''}</p>;
}
`,
  'FeedProp.tsx': `import { startPages } from './graphql';
/** The feed of Feed.tsx, its tag from a prop: the same list on the server. */
export function Screen({ tag = 'f' }: { tag?: string }) {
  const feed = startPages(
    (query, offset = 0) => query.feed({ tag, offset, limit: 2 }),
    (page, offset) => (page.length === 2 ? offset + 2 : null),
  );
  return <p>G[{feed.pages.flat().map((todo) => todo.text).join(',')}]{feed.hasMore ? 'more' : 'end'}</p>;
}
`,
  'Cursor.tsx': `import { startMutation, startPages } from './graphql';
export const handles: Record<string, (...args: any[]) => Promise<unknown>> = {};
export function Screen() {
  const mutation = startMutation();
  const feed = startPages(
    (query, after: string | null = null) => query.conn({ tag: 'f', first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  const nodes = feed.pages.flatMap((page) => page.edges.map((edge) => edge.node));
  handles.loadMore = () => feed.loadMore();
  handles.remove = (id: string) => mutation.removeTodo({ id }, { remove: nodes.find((todo) => todo.id === id)!, refetch: false });
  return <p>C[{nodes.map((todo) => todo.text).join(',')}]{feed.hasMore ? 'more' : 'end'}</p>;
}
`,
  'Outside.ts': `import type { Client } from '@urql/core';
import { connect } from './graphql';
/** A server action's result, handed to the client outside a component. */
export const accept = (client: Client, result: unknown) => connect(client).accept(result);
`,
  'index.tsx': `export * as List from './List';
export * as Outside from './Outside';
export * as Live from './Live';
export * as Feed from './Feed';
export * as FeedProp from './FeedProp';
export * as Cursor from './Cursor';
`,
};

const schema = buildSchema(sdl);
export type Mode = 'ok' | 'fail';
interface Row {
  id: string;
  text: string;
  done: boolean;
  tags: string[];
}
interface Held {
  name: string;
  vars: Record<string, unknown>;
  open(mode?: Mode, then?: () => Promise<unknown>): void;
  answered?: Mode;
}

/** graphql-js over todos: the rows `t1`, `t2` (tag a) and `f1`..`f5` (tag f). */
export function server() {
  let todos: Row[] = [
    { id: 't1', text: 'one', done: false, tags: ['a'] },
    { id: 't2', text: 'two', done: false, tags: ['a'] },
    ...[1, 2, 3, 4, 5].map((n) => ({ id: `f${n}`, text: `f${n}`, done: false, tags: ['f'] })),
  ];
  let made = 0;
  const held: Held[] = [];
  const heldQueries: Held[] = [];
  /** Every request as the server saw it: `M:` or `Q:` and the operation's name, with its variables in `sent`. */
  const requests: string[] = [];
  const sent: { name: string; vars: Record<string, unknown> }[] = [];
  let holding: RegExp | undefined;
  /** Queries the server answers with `{ "data": null }`, as no GraphQL server should. */
  let empty: ((vars: Record<string, unknown>) => boolean) | undefined;
  const find = (id: string) => todos.find((todo) => todo.id === id);
  const copy = (todo: Row) => ({ id: todo.id, text: todo.text, done: todo.done });
  const gate = (name: string, vars: Record<string, unknown>, effect: () => unknown) =>
    new Promise((resolve, reject) => {
      const entry: Held = {
        name,
        vars,
        // `then` runs after the server's change, before its answer leaves (an event the server sends meanwhile).
        open: (mode = 'ok', then) => {
          entry.answered = mode;
          const settle = (done: () => void) => (then ? void then().then(done, reject) : done());
          if (mode === 'fail') return settle(() => reject(new Error(`${name} refused`)));
          try {
            const value = effect();
            settle(() => resolve(value));
          } catch (error) {
            reject(error);
          }
        },
      };
      held.push(entry);
    });
  const add = (tag: string, text: string) => {
    const todo = { id: `s${++made}`, text: `S:${text}`, done: false, tags: [tag] };
    todos = [todo, ...todos];
    return copy(todo);
  };
  const tagged = (tag: string) => todos.filter((todo) => todo.tags.includes(tag));
  const rootValue = {
    todos: ({ tag }: { tag: string }) => tagged(tag).map(copy),
    feed: ({ tag, offset, limit }: { tag: string; offset: number; limit: number }) =>
      tagged(tag)
        .slice(offset, offset + limit)
        .map(copy),
    conn: ({ tag, first, after }: { tag: string; first: number; after: string | null }) => {
      const all = tagged(tag);
      const start = after ? all.findIndex((todo) => todo.id === after) + 1 : 0;
      const slice = all.slice(start, start + first);
      return {
        edges: slice.map((todo) => ({ cursor: todo.id, node: copy(todo) })),
        pageInfo: { hasNextPage: start + first < all.length, endCursor: slice.at(-1)?.id ?? null },
      };
    },
    addTodo: (vars: { tag: string; text: string }) => gate('addTodo', vars, () => add(vars.tag, vars.text)),
    renameTodo: (vars: { id: string; text: string }) =>
      gate('renameTodo', vars, () => {
        const todo = find(vars.id);
        if (!todo) return null;
        todo.text = `${vars.text.toUpperCase()}!`;
        return copy(todo);
      }),
    removeTodo: (vars: { id: string }) =>
      gate('removeTodo', vars, () => {
        if (!find(vars.id)) throw new Error('not found');
        todos = todos.filter((todo) => todo.id !== vars.id);
        return true;
      }),
  };
  const fetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
    const kind = body.query.trimStart().startsWith('mutation') ? 'M' : 'Q';
    const name = /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ?? '?';
    requests.push(`${kind}:${name}`);
    sent.push({ name, vars: body.variables ?? {} });
    const run = async () =>
      kind === 'Q' && empty?.(body.variables ?? {})
        ? { data: null }
        : graphql({ schema, source: body.query, variableValues: body.variables, rootValue });
    const result =
      kind === 'Q' && holding?.test(name)
        ? await new Promise((resolve) => {
            // Answered from the server's rows when the test lets it go.
            const entry: Held = {
              name,
              vars: body.variables ?? {},
              open: () => ((entry.answered = 'ok'), void run().then(resolve)),
            };
            heldQueries.push(entry);
          })
        : await run();
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  };
  const streams: {
    field: string;
    query: string;
    vars: Record<string, unknown>;
    next(value: unknown): void;
    closed: boolean;
  }[] = [];
  const subscribe = (query: string, vars: Record<string, unknown>) => ({
    subscribe(sink: { next(value: unknown): void }) {
      const field = /\{\s*(?:\w+:\s*)?(\w+)/.exec(query.slice(query.indexOf('{')))?.[1] ?? '?';
      const stream = { field, query, vars: vars ?? {}, next: (value: unknown) => sink.next(value), closed: false };
      streams.push(stream);
      return { unsubscribe: () => void (stream.closed = true) };
    },
  });
  /** One event of `field` (`todoAdded`, `todoChanged`, `todoRemoved`) to every open stream of it. */
  const emit = async (field: string, value: unknown) => {
    for (const stream of streams) {
      if (stream.closed || stream.field !== field) continue;
      const result = await graphql({
        schema,
        source: stream.query,
        variableValues: stream.vars,
        rootValue: { [field]: value },
      });
      stream.next(result);
    }
  };
  /** Answers the first unanswered mutation of the field, once it arrived; `then` runs between the server's change and its answer. */
  const answer = async (name: string, mode: Mode = 'ok', then?: () => Promise<unknown>) => {
    await until(() =>
      expect(
        held.some((entry) => entry.name === name && !entry.answered),
        `${name} did not arrive; requests: ${requests.join(',')}`,
      ).toBe(true),
    );
    held.find((entry) => entry.name === name && !entry.answered)!.open(mode, then);
  };
  /** Lets the first held query go, once one arrived. */
  const answerQuery = async () => {
    await until(() =>
      expect(
        heldQueries.some((entry) => !entry.answered),
        `no held query; requests: ${requests.join(',')}`,
      ).toBe(true),
    );
    heldQueries.find((entry) => !entry.answered)!.open();
  };
  return {
    fetch,
    subscribe,
    emit,
    answer,
    answerQuery,
    held,
    heldQueries,
    requests,
    sent,
    streams,
    todos: () => todos,
    /** Server-side edits made by someone else. */
    row: (id: string) => (find(id) ? copy(find(id)!) : undefined),
    put: (id: string, text: string) => {
      const todo = { id, text, done: false, tags: ['a'] };
      todos = [todo, ...todos];
      return copy(todo);
    },
    rename: (id: string, text: string) => copy(Object.assign(find(id)!, { text })),
    drop: (id: string) => void (todos = todos.filter((todo) => todo.id !== id)),
    holdQueries: (pattern: RegExp | undefined) => void (holding = pattern),
    answerEmpty: (which: typeof empty) => void (empty = which),
  };
}
export type Server = ReturnType<typeof server>;

export const CACHES = ['document cache', 'Graphcache'] as const;
export type Cache = (typeof CACHES)[number];
export type Screen = 'List' | 'Live' | 'Feed' | 'FeedProp' | 'Cursor';
const MARKERS: Record<Screen, string> = { List: 'L', Live: 'E', Feed: 'F', FeedProp: 'G', Cursor: 'C' };

/** The project for a framework, compiled once per test file. */
const projects = new Map<Framework, ReturnType<typeof build>>();
const project = (framework: Framework) => {
  let made = projects.get(framework);
  if (!made)
    projects.set(framework, (made = build('held-app', framework, sdl, files, 'index.tsx', {}, ['TACTIQL1360'])));
  return made;
};

/** Mounts the screens on a new client and server, and waits for their first load. */
export async function mount(framework: Framework, cache: Cache, screens: readonly Screen[]) {
  const { exports } = await project(framework);
  const api = server();
  const client = new Client({
    url: 'http://localhost/graphql',
    exchanges: [
      cache === 'Graphcache' ? graphcache(exports.graphcache ?? {}) : documentCache,
      afterCacheExchange(),
      subscriptionExchange({
        forwardSubscription: (request) => api.subscribe(request.query!, request.variables as never) as never,
      }),
      fetchExchange,
    ],
    fetch: api.fetch as never,
    preferGetMethod: false,
  });
  const view = await viewOf(framework, window as never);
  const { h, bindings } = view;
  view.render(
    h(
      bindings.Provider,
      { value: client },
      h(
        bindings.QueryBoundary,
        { pending: 'loading' },
        ...screens.map((name) => h(exports[name].Screen, { key: name })),
      ),
    ),
  );
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
  /** The functions a screen's last render handed out (`handles('List').rename('t1', 'text')`). */
  const handles = (name: Screen): Readonly<Record<string, any>> =>
    new Proxy(exports[name].handles, {
      get: (target, key: string) =>
        target[key] ??
        (() => {
          throw new Error(`${name} has no handle ${key}`);
        }),
    });
  /** What the screen marked `marker` shows (`L`, `E`, `F`, `C`), without its brackets and what follows them. */
  const shows = (marker: string) => new RegExp(`${marker}\\[([^\\]]*)\\]`).exec(view.text())?.[1];
  const trail = () => `requests: ${api.requests.join(',')}; screen: ${view.text()}`;
  /** What a call came to: `ok <value>` or `rejected <message>`, once it settled. */
  const outcome = (call: Promise<unknown>) =>
    call.then(
      (value) => `ok ${JSON.stringify(value)}`,
      (error: Error) => `rejected ${error.message}`,
    );
  const close = () => {
    console.warn = warn;
    view.unmount();
  };
  await until(() =>
    expect(
      screens.every((name) => view.text().includes(`${MARKERS[name]}[`)),
      trail(),
    ).toBe(true),
  );
  // The subscriptions are open (Preact opens them after the first render).
  if (screens.includes('Live'))
    await until(() => expect(api.streams.filter((stream) => !stream.closed).length, trail()).toBe(3));
  /** `api.accept(result)` on this client, as a server action's result outside a component. */
  const accept = (result: unknown) => exports.Outside.accept(client, result);
  return { api, client, view, warnings, handles, shows, trail, outcome, accept, close };
}
