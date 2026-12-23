/**
 * What a mutation's result, `refetch`, `remove`, `insert`, a typed patch and a subscription
 * event change on screen, against the executor of `optimistic.ts` behind urql's document
 * cache and Graphcache. The same scenarios run in React and Preact (`react-cache.test.ts`,
 * `preact-cache.test.ts`).
 */
import { cacheExchange, mapExchange, ssrExchange, subscriptionExchange, type Client, type Exchange, type OperationResult } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterEach, beforeEach, describe as vitestDescribe, expect, it as vitestIt, vi } from 'vitest';
import { fromPromise, mergeMap, pipe } from 'wonka';
import { painted } from './preact-frames.ts';
import { temporaryId, toDocument, type OperationArtifact, type Pages } from '../src/index.ts';
import type { NextCallback, PageCallback, PageVariables } from '../src/pages.ts';
import { insertItemsCopied, insertKeysComputed, insertsLookedAt } from '../src/list-overlays.ts';
import { overlayCount } from '../src/optimistic.ts';
import { connect } from '../src/client.ts';
import { afterCacheExchange } from '../src/reasons.ts';
import { mock, requestLog } from '../src/testing.ts';
import { createServer, gate, query, show, sleep, watchdog } from './optimistic.ts';
import type { Bindings, View } from './scenarios.ts';
import { quiet, until } from './scenarios.ts';
import { mirroredBindings, mirrorWith } from './mirror.ts';

interface Todo {
  id: string;
  done: boolean;
}

interface Connection {
  edges: { cursor: string; node: Todo }[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/** What the compiler lists for a result's todos: the key, and the fields other queries read. */
const TODO = { Todo: { keys: ['id'], fields: ['done'] } } as const;

const todosQuery = query('TodosQuery', 'query TodosQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');
const firstQuery = query('FirstQuery', 'query FirstQuery($limit: Int) { todos(limit: $limit) { __typename id done } }');
const boundedQuery = query('BoundedQuery', 'query BoundedQuery($first: Int, $limit: Int) { todos(first: $first, limit: $limit) { __typename id done } }');
const authorsQuery = query(
  'AuthorsQuery',
  'query AuthorsQuery($limit: Int) { todos(limit: $limit) { __typename id done author { __typename id name } } }',
);
const feedQuery: OperationArtifact = {
  ...query(
    'Feed_feedPagesQuery',
    'query Feed_feedPagesQuery($first: Int!, $after: String) { todoPages(first: $first, after: $after) { __typename ' +
      'edges { __typename cursor node { __typename id done } } pageInfo { __typename hasNextPage endCursor } } }',
  ),
  keys: { Todo: ['id'] },
};

const artifact = (name: string, document: string, more: Partial<OperationArtifact>): OperationArtifact => ({
  kind: 'mutation',
  name,
  id: name,
  document,
  ...more,
});

/** `mutation.setDone({ id, done })`: its result patches every query that shows the todo. */
const setDone = artifact(
  'SetDoneResult',
  'mutation SetDoneResult($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
  { typenames: ['Todo'], entities: TODO },
);
/** The same, with `optimistic: { id, done }`. */
const setDoneOptimistic = artifact(
  'SetDoneOptimistic',
  'mutation SetDoneOptimistic($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
  { typenames: ['Todo'], entities: TODO, optimistic: { keys: { Todo: ['id'] } } },
);
/** `mutation.saveTodo(args, { optimistic: { todo: { id, done } } })`: a payload wrapper without key fields. */
const saveTodo = artifact(
  'SaveMutation',
  'mutation SaveMutation($id: ID!, $done: Boolean!, $other: ID) { saveTodo(id: $id, done: $done, other: $other) { __typename todo { __typename id done } } }',
  { typenames: ['SavePayload', 'Todo'], entities: TODO, optimistic: { keys: {}, fields: { todo: { keys: { Todo: ['id'] } } } } },
);
/** `mutation.archive({ id }, { optimistic: { __typename: 'Todo', id, done: true } })`: a scalar result, a typed patch. */
const archive = artifact('ArchiveMutation', 'mutation ArchiveMutation($id: ID!) { archive(id: $id) }', {
  optimistic: { keys: {}, typed: { Todo: { keys: { Todo: ['id'] } } } },
});
/** The same without an optimistic value. */
const archivePlain = artifact('ArchivePlain', 'mutation ArchivePlain($id: ID!) { archive(id: $id) }', {});
/** `mutation.deleteTodo({ id }, { remove })`. */
const deleteTodo = artifact('DeleteMutation', 'mutation DeleteMutation($id: ID!) { deleteTodo(id: $id) }', {
  entities: { Todo: { keys: ['id'], fields: [] } },
});
/** `mutation.addTodo({ text }, { insert })`. */
/** The feed's pages with the lists the compiler writes: its items are a list, paged by `first` and `after`. */
const feedRuled: OperationArtifact = { ...feedQuery, open: ['[Todo]'], pagedBy: ['after', 'first'] };
/** The same, as if its field took `done` too (`todoPages(first:, after:, done:)`): a filter by it. */
const feedByDone: OperationArtifact = { ...feedRuled, pagedBy: ['after', 'done', 'first'] };
/** The todos query with the lists the compiler writes, its definition declaring `stableUnder: ['done']`. */
const listRuled: OperationArtifact = { ...query('ListQuery', 'query ListQuery($limit: Int) { todos(limit: $limit) { __typename id done } }'), open: ['[Todo]'] };
const listStable: OperationArtifact = { ...listRuled, pagedBy: ['limit'], stableUnder: ['done'] };
/** The same, as if its field took `done` too (`todos(limit:, done:)`): a filter by it. */
const listByDone: OperationArtifact = { ...listStable, pagedBy: ['done', 'limit'] };
/** `mutation.rename({ id, text })`: its result carries the todo's text, which the feed does not show. */
const rename = artifact('RenameMutation', 'mutation RenameMutation($id: ID!, $text: String!) { rename(id: $id, text: $text) { __typename id done text } }', {
  typenames: ['Todo'],
  entities: { Todo: { keys: ['id'], fields: ['done', 'text'] } },
});
/** `mutation.setDone({ id, done })` selecting only the todo's id: it changes the todo and says nothing of how. */
const setDoneKeyOnly = artifact('SetDoneKeyOnly', 'mutation SetDoneKeyOnly($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id } }', {
  typenames: ['Todo'],
  entities: { Todo: { keys: ['id'], fields: [] } },
});
/** One todo by id, with the lists the compiler writes: what it reads of the todo. */
const todoQuery: OperationArtifact = {
  ...query('TodoQuery', 'query TodoQuery($id: ID!) { todo(id: $id) { __typename id done } }'),
  reads: { Todo: ['done'] },
};
const addTodo = artifact('AddMutation', 'mutation AddMutation($text: String!) { addTodo(text: $text) { __typename id done } }', {
  typenames: ['Todo'],
  entities: TODO,
});
const changed: OperationArtifact = {
  kind: 'subscription',
  name: 'ChangedSubscription',
  id: 'ChangedSubscription',
  document: 'subscription ChangedSubscription { todoChanged { __typename id done } }',
  typenames: ['Todo'],
  entities: TODO,
};

type Mutate = (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
type Subscribe = (artifact: OperationArtifact, field: string, variables: object, reducer?: unknown, options?: object) => unknown;

/** A subscription transport the test pushes events through. */
function events() {
  const sinks: { next(value: unknown): void }[] = [];
  const exchange = subscriptionExchange({
    forwardSubscription: () => ({
      subscribe(sink: { next(value: unknown): void }) {
        sinks.push(sink);
        return { unsubscribe: () => void sinks.splice(sinks.indexOf(sink), 1) };
      },
    }),
  });
  return { exchange, push: (todo: Todo) => sinks.forEach((sink) => sink.next({ data: { todoChanged: { __typename: 'Todo', ...todo } } })), sinks };
}

/** The feed's operation for the mirrored list (`todoHistory`), keeping the forward one's response key and variable names (see mirror.ts). */
const mirrorFeed = mirrorWith([[/todoPages\(first: \$first, after: \$after/g, () => 'todoPages: todoHistory(last: $first, before: $after']]);
/** What a feed test's body names: the feed component. */
const FEED_TEST = /\bFeed\b/;

/**
 * These scenarios never reset an error boundary: a view without `reset` runs them.
 * `direction: 'previous'` runs the feed's tests again as a `{ previous }` feed over the mirrored
 * list, case for case (see mirror.ts): what it shows, read the other way, is what the forward feed shows.
 */
export function cacheScenarios(view: Omit<View, 'reset'>, forward: Bindings & { startSubscription: unknown }, direction: 'next' | 'previous' = 'next'): void {
  const { h, Suspense, Boundary } = view;
  const mirrored = direction === 'previous';
  const bindings = mirrored ? mirroredBindings(forward, mirrorFeed) : forward;
  // Inside a group of feed tests (a describe whose body names the feed), every test runs.
  let feedGroup = false;
  const mirroredIt = (skip: boolean) => (name: string, fn: () => unknown, timeout?: number) => {
    if (feedGroup || FEED_TEST.test(String(fn))) vitestIt.skipIf(skip)(`${name} (a { previous } feed)`, fn as () => Promise<void>, timeout);
  };
  const it = (mirrored ? Object.assign(mirroredIt(false), { skipIf: mirroredIt }) : vitestIt) as typeof vitestIt;
  const describe = (mirrored
    ? (name: string, fn: () => void) => {
        if (!FEED_TEST.test(String(fn))) return;
        vitestDescribe(name, () => {
          feedGroup = true;
          try {
            fn();
          } finally {
            feedGroup = false;
          }
        });
      }
    : vitestDescribe) as typeof vitestDescribe;
  const startQuery = bindings.startQuery as (artifact: OperationArtifact, variables?: object) => { todos: Todo[] };
  const startPages = bindings.startPages as <T>(artifact: OperationArtifact, variables: PageVariables, page: PageCallback, next: NextCallback) => Pages<T>;
  const startMutation = bindings.startMutation as () => Mutate;
  const startSubscription = bindings.startSubscription as () => Subscribe;

  const app = (client: Client, children: unknown[]) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, ...children)));

  const seen = {
    texts: [] as string[],
    mutate: undefined as unknown as Mutate,
    feed: undefined as Pages<Connection> | undefined,
    list: undefined as unknown,
  };

  // @urql/preact keeps suspended queries by request key across clients: every test has its own limit.
  let run = 1000;
  function Todos() {
    const data = startQuery(todosQuery, { limit: run });
    const text = show(data.todos);
    seen.texts.push(text);
    return h('p', null, text);
  }
  function First() {
    const data = startQuery(firstQuery, { limit: run + 2 });
    return h('p', null, `first ${show(data.todos.slice(0, 2))}`);
  }
  /** `ruled`: compiled with the lists (`feedRuled`, or the artifact given), with `stableUnder` when given. */
  function Feed({ ruled, stableUnder }: { ruled?: boolean | OperationArtifact; stableUnder?: string[] }) {
    const feed = (startPages as (...args: unknown[]) => Pages<Connection>)(
      typeof ruled === 'object' ? ruled : ruled ? feedRuled : feedQuery,
      (after: string | null = null) => [{ first: 2, after }, after],
      (data: unknown) => (data as { todoPages: Connection }).todoPages,
      (page: unknown) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
      ...(stableUnder ? [{ stableUnder }] : []),
    );
    seen.feed = feed;
    return h('p', null, `feed ${show(feed.pages.flatMap((page) => page.edges).map((edge) => edge.node))}`);
  }
  /**
   * The todos read as a list bounded by `first: 5` (the test server leaves `first` out: it executes without validating, so
   * the list shows every todo): what an insert `into: { …, args: { first: 5, limit } }` names.
   */
  function Bounded({ limit }: { limit: number }) {
    const data = startQuery(boundedQuery, { first: 5, limit });
    return h('p', null, show(data.todos));
  }
  /** A plain query of the todos, compiled with the lists (`listRuled`, or the artifact given). */
  function List({ artifact }: { artifact: OperationArtifact }) {
    const data = startQuery(artifact, { limit: run });
    seen.list = data;
    return h('p', null, `list ${show(data.todos)}`);
  }
  function Authors() {
    const data = startQuery(authorsQuery, { limit: run }) as unknown as { todos: (Todo & { author: { name: string } | null })[] };
    return h('p', null, data.todos.map((todo) => `${todo.id}:${todo.author?.name ?? '-'}`).join(' '));
  }
  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }
  function Detail({ id }: { id: string }) {
    const data = startQuery(todoQuery, { id }) as unknown as { todo: Todo };
    return h('p', null, `detail ${data.todo ? show([data.todo]) : 'gone'}`);
  }
  function Events({ refetch }: { refetch?: string[] }) {
    const event = startSubscription()(changed, 'todoChanged', {}, undefined, refetch ? { refetch } : undefined) as Todo | undefined;
    return h('p', null, `event ${event ? show([event]) : '-'}`);
  }

  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
  });
  afterEach(() => {
    view.unmount();
    dog?.restore();
    vi.restoreAllMocks();
    expect(dog?.tripped, 'the event loop was starved by microtasks queued without end').toBe(false);
  });

  const start = (client: Client, ...children: unknown[]) => {
    run++;
    seen.texts = [];
    view.render(app(client, children));
    return client;
  };
  const text = () => view.text();
  const list = () => /^[^f]*?((?:\S+:[ox] ?)+)/.exec(text())?.[1]?.trim() ?? '';
  const plain = (client: Client) => overlayCount(client) === 0;
  const after = (server: ReturnType<typeof createServer>, operation: string, answered: number) =>
    server.requests.filter((request) => request.operation === operation && request.after >= answered);
  const ALL = 't1:o t2:o t3:o t4:o t5:o';

  it("patches every query that shows a mutation result's objects before the refetch answers", async () => {
    const server = createServer();
    // Every refetch, the feed's pages included, takes longer than the patch may.
    server.delay = (request) => (request.operation.endsWith('Query') && request.after > 0 ? 250 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
    await seen.mutate(setDone, 'setDone', { id: 't1', done: true });
    // The result is in; the cache's refetches are not.
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofeed t1:x t2:o'), 150);
    expect(after(server, 'TodosQuery', 1)).toHaveLength(1);
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofeed t1:x t2:o');
  });

  for (const exchange of ['document cache', 'Graphcache'] as const) {
    it(`patches the screen with the result and requests nothing else with refetch: false (${exchange})`, async () => {
      const server = createServer();
      start(server.client(exchange === 'Graphcache' ? graphcache() : cacheExchange), h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
      await seen.mutate(setDone, 'setDone', { id: 't2', done: true }, { refetch: false });
      await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:ofeed t1:o t2:x'));
      await sleep(60);
      // urql's document cache drops its copy of the queries of the result's types before it asks
      // to refetch them: the refetch is not sent, but a binding that subscribes again (Preact's
      // does, after a commit) asks the network. Graphcache keeps its data and asks nothing.
      for (const operation of ['TodosQuery', 'Feed_feedPagesQuery']) {
        if (exchange === 'Graphcache') expect(after(server, operation, 1)).toEqual([]);
        else expect(after(server, operation, 1).length).toBeLessThanOrEqual(1);
      }
      expect(text()).toBe('t1:o t2:x t3:o t4:o t5:ofeed t1:o t2:x');
    });
  }

  it('refetches only the queries of the types refetch names, instead of those of the result', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await seen.mutate(setDone, 'setDone', { id: 't3', done: true }, { refetch: ['User'] });
    await until(() => expect(text()).toBe('t1:o t2:o t3:x t4:o t5:o'));
    await sleep(60);
    // At most the request of a binding that subscribes again (see refetch: false above).
    expect(after(server, 'TodosQuery', 1).length).toBeLessThanOrEqual(1);
    const before = after(server, 'TodosQuery', 1).length;
    await seen.mutate(setDone, 'setDone', { id: 't3', done: false }, { refetch: ['Todo'] });
    await until(() => expect(after(server, 'TodosQuery', 1).length).toBeGreaterThan(before));
    await until(() => expect(text()).toBe(ALL));
  });

  it('confirms the object inside a payload wrapper by identity: a result without it takes it back', async () => {
    const server = createServer();
    server.locked.add('t1');
    const held = gate();
    server.hold = (request) => (request.operation === 'SaveMutation' ? held.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const done = seen.mutate(saveTodo, 'saveTodo', { id: 't1', done: true, other: 'none' }, { optimistic: { todo: { id: 't1', done: true } } });
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    held.release();
    expect(await done).toEqual({ __typename: 'SavePayload', todo: null });
    await until(() => expect(text()).toBe(ALL));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('takes back the patch of the object a payload wrapper named when the result holds another one, and shows that one', async () => {
    const server = createServer();
    server.locked.add('t1');
    server.todos[1]!.done = true;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o'));
    server.todos[1]!.done = false;
    await seen.mutate(saveTodo, 'saveTodo', { id: 't1', done: true, other: 't2' }, { optimistic: { todo: { id: 't1', done: true } } });
    await until(() => expect(text()).toBe(ALL));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('keeps an overlapping edit of the same object when a payload wrapper comes back without it', async () => {
    const server = createServer();
    const wrapper = gate();
    const edit = gate();
    server.hold = (request) => (request.operation === 'SaveMutation' ? wrapper.promise : request.operation === 'SetDoneOptimistic' ? edit.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    server.locked.add('t1');
    const saved = seen.mutate(saveTodo, 'saveTodo', { id: 't1', done: true, other: 'none' }, { optimistic: { todo: { id: 't1', done: true } } });
    const edited = seen.mutate(setDoneOptimistic, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    wrapper.release();
    await saved;
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await sleep(30);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    server.locked.delete('t1');
    server.todos[0]!.done = true;
    edit.release();
    await edited;
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
  });

  // A first load is one render per answer: the render the answer wakes, the same frame once.
  // Preact renders it twice, @urql/preact's own doing: its `useSource` subscribes in an effect
  // after the first commit, and its first two values (`fetching: true`, then the cached result)
  // each set state with a new object, so the mount renders once more with the same data. The
  // second frame is the first one again (no other content reaches the screen). This `2` turns
  // red once @urql/preact renders a cached first load once.
  const rendersOfFirstLoad = view.frames ? 2 : 1; // `frames`: Preact's view only
  for (const [label, exchange] of [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const) {
    it(`a first load renders its data once per answer (${label})`, async () => {
      const server = createServer();
      start(server.client(exchange()), h(Todos, { key: 'todos' }));
      await until(() => expect(text()).toBe(ALL));
      await painted();
      await painted();
      expect(seen.texts).toEqual(Array.from({ length: rendersOfFirstLoad }, () => ALL));
    });
  }

  it('shows a typed patch of a mutation that returns a scalar at once, and refetches the queries it matched', async () => {
    const server = createServer();
    const held = gate();
    // The refetch is held too: while it is on its way the patch stays, whatever the machine's load.
    const refetched = gate();
    server.hold = (request) => (request.operation === 'ArchiveMutation' ? held.promise : request.operation === 'TodosQuery' && request.after >= 1 ? refetched.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    // What renders from the mutation on (the first load may render more than once under load).
    const from = seen.texts.length;
    const done = seen.mutate(archive, 'archive', { id: 't4' }, { optimistic: { __typename: 'Todo', id: 't4', done: true } });
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:x t5:o'));
    held.release();
    expect(await done).toBe(true);
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    expect(text()).toBe('t1:o t2:o t3:o t4:x t5:o');
    expect(plain(client)).toBe(false);
    refetched.release();
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toBe('t1:o t2:o t3:o t4:x t5:o');
    expect(seen.texts.slice(from).filter((shown) => shown.includes('t4:o'))).toEqual([]);
  });

  it('takes a typed patch back when the mutation fails', async () => {
    const server = createServer();
    server.fail = (request) => request.operation === 'ArchiveMutation';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await expect(seen.mutate(archive, 'archive', { id: 't4' }, { optimistic: { __typename: 'Todo', id: 't4', done: true } })).rejects.toThrow(/down/);
    await until(() => expect(text()).toBe(ALL));
    expect(plain(client)).toBe(true);
  });

  it('refetches nothing after a mutation that returns a scalar without options, and says so once per call site', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await seen.mutate(archivePlain, 'archive', { id: 't5' });
    await seen.mutate(archivePlain, 'archive', { id: 't5' });
    await sleep(40);
    expect(after(server, 'TodosQuery', 1)).toEqual([]);
    expect(text()).toBe(ALL);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/archive\(\) returns no object .*refetch: \['Todo'\]/);
  });

  it('asks the network once when a query mounts with a cached result from before a patch of its types', async () => {
    const server = createServer();
    const client = server.client();
    start(client, h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(`${ALL}first t1:o t2:o`));
    view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe(ALL));
    // A scalar result: urql's document cache keeps the cached FirstQuery as it was.
    await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    view.render(app(client, [h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofirst t1:x t2:o'));
    await until(() => expect(after(server, 'FirstQuery', 1)).toHaveLength(1));
    await sleep(40);
    expect(after(server, 'FirstQuery', 1)).toHaveLength(1);
    expect(after(server, 'TodosQuery', 1)).toEqual([]);
  });

  it('hides a removed object from every list while the mutation runs, and shows it again when it fails', async () => {
    const server = createServer();
    const held = gate();
    server.hold = (request) => (request.operation === 'DeleteMutation' ? held.promise : undefined);
    server.fail = (request) => request.operation === 'DeleteMutation';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
    const done = seen.mutate(deleteTodo, 'deleteTodo', { id: 't2' }, { remove: { __typename: 'Todo', id: 't2' } });
    await until(() => expect(text()).toBe('t1:o t3:o t4:o t5:ofeed t1:o'));
    // A feed's pages stay as they are: the next page starts where the server's did.
    expect(seen.feed!.pages).toHaveLength(1);
    held.release();
    await expect(done).rejects.toThrow(/down/);
    await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
    expect(plain(client)).toBe(true);
  });

  it('keeps a removed object hidden until the lists have data from after the mutation', async () => {
    const server = createServer();
    server.delay = (request) => (request.after > 0 && request.operation !== 'DeleteMutation' ? 60 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const todo = { __typename: 'Todo', id: 't3', done: false };
    await seen.mutate(deleteTodo, 'deleteTodo', { id: 't3' }, { remove: todo });
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(seen.texts.every((shown, index) => index < seen.texts.indexOf('t1:o t2:o t4:o t5:o') || !shown.includes('t3'))).toBe(true);
    expect(text()).toBe('t1:o t2:o t4:o t5:o');
  });

  it('removes with one request only when refetch is false, and keeps the object hidden', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await seen.mutate(deleteTodo, 'deleteTodo', { id: 't5' }, { remove: { __typename: 'Todo', id: 't5' }, refetch: false });
    await sleep(60);
    expect(server.requests.filter((request) => request.after >= 1)).toEqual([]);
    expect(text()).toBe('t1:o t2:o t3:o t4:o');
  });

  it('shows an inserted object in its list, then the object the server returned in its place until the list is refetched, never twice', async () => {
    const server = createServer();
    server.delay = (request) => (request.after > 0 && request.operation === 'TodosQuery' ? 60 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
      insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
      refetch: [],
    });
    await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
    await done;
    // The server's object takes the value's place. An insert refetches its list, with
    // refetch: [] too (no type named); the object stays until that is in.
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    expect(text()).toBe(`t6:o ${ALL}`);
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe(`t6:o ${ALL}`);
    expect(seen.texts.some((shown) => shown.includes(id) && shown.includes('t6'))).toBe(false);
  });

  // `refetch: false` with an insert: the developer's word that the server's list has the object
  // at `at`. Nothing is asked; the row stays until the list is next asked for any reason.
  it('with refetch: false an insert asks nothing: the object the server returned takes the value\'s place until the list is next asked', async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const id = temporaryId();
      const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } }, refetch: false });
      await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
      await done;
      await until(() => expect(text()).toBe(`t6:o ${ALL}`));
      await sleep(60);
      expect(server.requests.filter((request) => request.after >= 1 && request.operation === 'TodosQuery')).toEqual([]);
      expect(plain(client)).toBe(false);
      // The list's next answer (another mutation asks it again) is the server's list: it has t6 where the insert put it.
      await seen.mutate(setDone, 'setDone', { id: 't2', done: true });
      await until(() => expect(plain(client)).toBe(true), 1000);
      expect(text()).toBe('t6:o t1:o t2:x t3:o t4:o t5:o');
      expect(warn).not.toHaveBeenCalled();
      expect(seen.texts.some((shown) => shown.includes(id) && shown.includes('t6'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('with refetch: false, the list\'s next answer that has the object elsewhere than insert.at says so in development, and shows the server\'s list', async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id: temporaryId(), done: false }, at: 'end' }, refetch: false });
      await until(() => expect(text()).toBe(`${ALL} t6:o`));
      await seen.mutate(setDone, 'setDone', { id: 't2', done: true });
      await until(() => expect(plain(client)).toBe(true), 1000);
      expect(text()).toBe('t6:o t1:o t2:x t3:o t4:o t5:o');
      expect(warn.mock.calls.flat().join('\n')).toMatch(/AddMutation inserted Todo:.*t6.* at the end .* with refetch: false, and the server's list has it at 0 of 6/);
    } finally {
      warn.mockRestore();
    }
  });

  it('with refetch: false, an end insert into a list bounded by first that shows all of it is asked: the row would be past its end', async () => {
    const server = createServer();
    // start() moves run on: the limit the screen reads, the insert's too.
    const limit = run + 1;
    start(server.client(), h(Bounded, { key: 'todos', limit }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo', args: { first: 5, limit } }, value: { __typename: 'Todo', id: temporaryId(), done: false }, at: 'end' }, refetch: false });
    await until(() => expect(after(server, 'BoundedQuery', 1)).toHaveLength(1));
    await until(() => expect(text()).toBe(`t6:o ${ALL}`));
  });

  it('with refetch: false, a result without an object of the list\'s type to take the value\'s place: the list is asked', async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    await seen.mutate(deleteTodo, 'deleteTodo', { id: 't5' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } }, refetch: false });
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe('t1:o t2:o t3:o t4:o');
  });

  // The compiler selects on the result every field the value writes; a field the result still lacks (one with
  // arguments, a hand-written artifact) would keep the value's: the list is asked, as for a result with no object.
  it('with refetch: false, a result whose object lacks a field the value writes: the list is asked, and shows the server\'s', async () => {
    const server = createServer();
    const keyOnly = artifact('AddKeyOnly', 'mutation AddKeyOnly($text: String!) { addTodo(text: $text) { __typename id } }', { typenames: ['Todo'], entities: { Todo: { keys: ['id'], fields: [] } } });
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    await seen.mutate(keyOnly, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: true } }, refetch: false });
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe(`t6:o ${ALL}`);
  });

  it('a result that carries every field an end insert into a feed writes takes its place, asking nothing with refetch: false; one that lacks a field asks the feed', async () => {
    const server = createServer();
    const keyOnly = artifact('AddKeyOnly', 'mutation AddKeyOnly($text: String!) { addTodo(text: $text) { __typename id } }', { typenames: ['Todo'], entities: { Todo: { keys: ['id'], fields: [] } } });
    const client = start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('feed t1:o t2:o'));
    void seen.feed!.loadMore();
    await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o'));
    void seen.feed!.loadMore();
    await until(() => expect(seen.feed!.hasMore).toBe(false));
    await until(() => expect(text()).toBe(`feed ${ALL}`));
    const pages = () => after(server, 'Feed_feedPagesQuery', 1);
    // The server makes it not done: the result says so, in place of the value's done.
    const into = { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' };
    await seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into, value: { __typename: 'Todo', id: temporaryId(), done: true }, at: 'end' }, refetch: false });
    await until(() => expect(text()).toBe(`feed ${ALL} t6:o`));
    await sleep(60);
    expect(pages()).toEqual([]);
    // Its result has no done: the row would keep the value's, so the feed is asked.
    await seen.mutate(keyOnly, 'addTodo', { text: 'newer' }, { insert: { into, value: { __typename: 'Todo', id: temporaryId(), done: true }, at: 'end' }, refetch: false });
    await until(() => expect(pages().length).toBeGreaterThan(0));
    await until(() => expect(plain(client)).toBe(true), 1000);
    // The page it went into is the server's: no row shows the value's done.
    await until(() => expect(text()).not.toContain(':x'));
  });

  it('takes an inserted object back when the mutation fails', async () => {
    const server = createServer();
    server.fail = (request) => request.operation === 'AddMutation';
    // The failure waits until the insert was seen: a busy machine polls too late for a failure that comes at once.
    const failure = gate();
    server.hold = (request) => (request.operation === 'AddMutation' ? failure.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
      insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false }, at: 'end' },
    });
    const failed = expect(done).rejects.toThrow(/down/);
    await until(() => expect(text()).toBe(`${ALL} ${id}:o`));
    failure.release();
    await failed;
    await until(() => expect(text()).toBe(ALL));
    expect(plain(client)).toBe(true);
  });

  it("inserts into a feed's connection at its start, and at its end only once every page is loaded", async () => {
    const server = createServer();
    const held = gate();
    server.hold = (request) => (request.operation === 'AddMutation' ? held.promise : undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('feed t1:o t2:o'));
    const first = temporaryId();
    const last = temporaryId();
    const feed = { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' };
    const atStart = seen.mutate(addTodo, 'addTodo', { text: 'a' }, { insert: { into: feed, value: { __typename: 'Todo', id: first, done: false } } });
    const atEnd = seen.mutate(addTodo, 'addTodo', { text: 'b' }, { insert: { into: feed, value: { __typename: 'Todo', id: last, done: false }, at: 'end' } });
    await until(() => expect(text()).toBe(`feed ${first}:o t1:o t2:o`));
    // The edge has what the feed's edges select, with the cursor of the edge that was first: a page asked from it asks what it did.
    const edge = seen.feed!.pages[0]!.edges[0]!;
    expect(edge.cursor).toBe(seen.feed!.pages[0]!.edges[1]!.cursor);
    expect(seen.feed!.hasMore).toBe(true);
    held.release();
    await Promise.all([atStart, atEnd]);
    await until(() => expect(plain(client)).toBe(true), 1000);
    await until(() => expect(text()).toBe('feed t7:o t6:o'));
    expect(warn).not.toHaveBeenCalled();
  });

  it('shows an inserted value that lacks a field the list selects nowhere, and says which field in development', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    server.fail = (request) => request.operation === 'AddMutation';
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
      insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id: temporaryId() } },
    });
    await expect(done).rejects.toThrow();
    expect(seen.texts.every((shown) => !shown.includes('temporary'))).toBe(true);
    expect(warn.mock.calls.flat().join('\n')).toMatch(/the list's items select "done", which insert.value does not have/);
  });

  it('inserts a value holding query data with a smaller selection: the object as the list has it, without reading what is not selected', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createServer();
    for (const todo of server.todos) todo.author = { id: 'u1', name: 'Ada' };
    const held = gate();
    server.hold = (request) => (request.operation === 'AddMutation' ? held.promise : undefined);
    const client = start(server.client(), h(Authors, { key: 'authors' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:Ada t2:Ada t3:Ada t4:Ada t5:Ada'));
    // The viewer, from a query that selects only its id: in development, reading anything
    // else of it throws, as the runtime's guard of query data does.
    const viewer = new Proxy({ __typename: 'User', id: 'u1' } as Record<string, unknown>, {
      get: (target, name) => {
        if (typeof name === 'string' && !(name in target)) throw new Error(`"${name}" is not selected`);
        return target[name as string];
      },
    });
    const id = temporaryId();
    const done = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
      insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false, author: viewer } },
    });
    await until(() => expect(text()).toBe(`${id}:Ada t1:Ada t2:Ada t3:Ada t4:Ada t5:Ada`));
    held.release();
    await done;
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('patches the screen with subscription events and refetches nothing, unless the subscription names types', async () => {
    const server = createServer();
    const transport = events();
    const client = start(server.client(cacheExchange, transport.exchange), h(Todos, { key: 'todos' }), h(Events, { key: 'events' }));
    await until(() => expect(text()).toBe(`${ALL}event -`));
    await until(() => expect(transport.sinks).toHaveLength(1));
    transport.push({ id: 't2', done: true });
    await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:oevent t2:x'));
    await sleep(40);
    expect(server.requests.filter((request) => request.operation === 'TodosQuery')).toHaveLength(1);
    // A stream of connect(client) patches too, and refetches the types it names on each event.
    const stream = connect(client).subscription(changed, 'todoChanged', {}, { refetch: ['Todo'] })[Symbol.asyncIterator]();
    const next = stream.next();
    // urql shares one stream between subscribers of the same subscription.
    await sleep(10);
    server.todos[2]!.done = true;
    transport.push({ id: 't3', done: true });
    expect(await next).toEqual({ done: false, value: { __typename: 'Todo', id: 't3', done: true } });
    await until(() => expect(server.requests.filter((request) => request.operation === 'TodosQuery')).toHaveLength(2));
    await until(() => expect(list()).toBe('t1:o t2:x t3:x t4:o t5:o'));
    await stream.return!();
  });

  const caches = [['document cache', () => cacheExchange], ['Graphcache', () => graphcache()]] as const;

  // `insert` and `remove` of a subscription: each event's object goes into a list, or out of the
  // lists, as the server's, and nothing is asked.
  describe("a subscription's insert and remove", () => {
    const TODOS = { parent: null, key: 'todos', type: 'Todo' } as const;
    function Inserting({ at, into = TODOS }: { at?: 'start' | 'end'; into?: object }) {
      startSubscription()(changed, 'todoChanged', {}, undefined, { insert: { into, ...(at ? { at } : {}) } });
      return null;
    }
    let renders = 0;
    function Counted() {
      const data = startQuery(todosQuery, { limit: run });
      renders++;
      return h('p', null, show(data.todos));
    }
    const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => `e${from + index}:o`).join(' ');

    for (const [label, exchange] of caches) {
      it(`puts each event's object into the list at insert.at, asks nothing, and 500 events share one overlay (${label})`, async () => {
        const server = createServer();
        const transport = events();
        renders = 0;
        const client = start(server.client(exchange(), transport.exchange), h(Counted, { key: 'todos' }), h(Inserting, { key: 'events', at: 'end' }));
        await until(() => expect(text()).toBe(ALL));
        await until(() => expect(transport.sinks).toHaveLength(1));
        const asked = server.requests.length;
        const before = renders;
        const keyed = insertKeysComputed();
        const copied = insertItemsCopied();
        const looked = insertsLookedAt();
        for (let index = 0; index < 250; index++) transport.push({ id: `e${index}`, done: false });
        await until(() => expect(text()).toBe(`${ALL} ${ids(0, 250)}`));
        for (let index = 250; index < 500; index++) {
          transport.push({ id: `e${index}`, done: false });
          if (index % 50 === 49) await sleep(0);
        }
        await until(() => expect(text()).toBe(`${ALL} ${ids(0, 500)}`));
        // An insert looks its object up in the keys of the list, computed once a list: what that costs
        // grows with the events (the server's rows, keyed again as the overlay applies), not with the
        // rows the events put in (a scan of the list per insert computed 43 million keys here).
        expect(insertKeysComputed() - keyed).toBeLessThan(500 * 4 * 5);
        // Each application of the overlay makes the list once, after its inserts (it was a copy of the
        // list for each insert: 43 million items copied here).
        expect(insertItemsCopied() - copied).toBeLessThan(2 * 500 * 505);
        // An object of the data looks at the inserts into its own lists, not at every insert (each row
        // looked at each event's: 85 million looks here).
        expect(insertsLookedAt() - looked).toBeLessThan(2 * 500 * 500);
        expect(overlayCount(client)).toBe(1);
        // A render per burst of events, not per event.
        expect(renders - before).toBeLessThanOrEqual(12);
        // An event of a row the list shows patches it, where it is.
        transport.push({ id: 'e3', done: true });
        await until(() => expect(text()).toContain(' e2:o e3:x e4:o '));
        await sleep(40);
        expect(server.requests.length).toBe(asked);
        expect(text().split(' ').filter((shown) => shown.startsWith('e3:'))).toHaveLength(1);
      });
    }

    it('puts the events of connect(client).subscription into the list, or out of it, as a component\'s, and asks nothing', async () => {
      const server = createServer();
      const transport = events();
      const client = start(server.client(cacheExchange, transport.exchange), h(Todos, { key: 'todos' }));
      await until(() => expect(text()).toBe(ALL));
      const asked = server.requests.length;
      // `into` as the compiler writes it: where the runtime finds the list.
      const stream = connect(client).subscription(changed, 'todoChanged', {}, { insert: { into: TODOS as never, at: 'end' } })[Symbol.asyncIterator]();
      const next = stream.next();
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 'e1', done: false });
      expect(await next).toEqual({ done: false, value: { __typename: 'Todo', id: 'e1', done: false } });
      for (let index = 2; index <= 20; index++) transport.push({ id: `e${index}`, done: false });
      await until(() => expect(text()).toBe(`${ALL} ${Array.from({ length: 20 }, (_, index) => `e${index + 1}:o`).join(' ')}`));
      // The loop's events into the list are one entry of the optimistic store.
      expect(overlayCount(client)).toBe(1);
      await stream.return!();
      const removing = connect(client).subscription(changed, 'todoChanged', {}, { remove: true })[Symbol.asyncIterator]();
      const removed = removing.next();
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 't2', done: false });
      await removed;
      await until(() => expect(text()).not.toContain('t2:'));
      await sleep(40);
      expect(server.requests.length).toBe(asked);
      await removing.return!();
    });

    it('puts an event at the start where insert.at is left out, and keeps it until the list is next asked', async () => {
      const server = createServer();
      const transport = events();
      const client = start(server.client(cacheExchange, transport.exchange), h(Todos, { key: 'todos' }), h(Inserting, { key: 'events' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 'e1', done: false });
      await until(() => expect(text()).toBe(`e1:o ${ALL}`));
      // The list asked again for another reason: the server's list, which has no e1, shows.
      await seen.mutate(setDone, 'setDone', { id: 't2', done: true });
      await until(() => expect(plain(client)).toBe(true), 1000);
      expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o');
    });

    it('shows the row of a mutation of this page once when its event comes too, before or after the result', async () => {
      const server = createServer();
      const transport = events();
      const answer = gate();
      server.hold = (request) => (request.operation === 'AddMutation' && request.variables.text === 'held' ? answer.promise : undefined);
      start(server.client(cacheExchange, transport.exchange), h(Todos, { key: 'todos' }), h(Inserting, { key: 'events', at: 'end' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      await until(() => expect(transport.sinks).toHaveLength(1));
      const add = (text: string) => seen.mutate(addTodo, 'addTodo', { text }, {
        insert: { into: TODOS, value: { __typename: 'Todo', id: temporaryId(), done: false }, at: 'end' },
        refetch: false,
      });
      // After the result: the event's row is the one the list shows.
      await add('first');
      await until(() => expect(text()).toBe(`${ALL} t6:o`));
      transport.push({ id: 't6', done: false });
      await sleep(30);
      expect(text()).toBe(`${ALL} t6:o`);
      // Before the result: the event's row and the value both show until the result says they are one.
      const held = add('held');
      await until(() => expect(server.todos.map((todo) => todo.id)).toContain('t7'));
      transport.push({ id: 't7', done: false });
      await until(() => expect(text()).toMatch(new RegExp(`^${ALL} t6:o \\S+:o t7:o$`)));
      answer.release();
      await held;
      await until(() => expect(text()).toBe(`${ALL} t6:o t7:o`));
      expect(seen.texts.filter((shown) => shown.split(' ').filter((each) => each === 't6:o').length > 1)).toEqual([]);
    });

    it('leaves the end of a list bounded by first alone where it shows all of it, and says so once in development', async () => {
      const server = createServer();
      const transport = events();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      // start() moves run on: the limit the screen reads, the event's too.
      const limit = run + 1;
      start(server.client(cacheExchange, transport.exchange), h(Bounded, { key: 'todos', limit }), h(Inserting, { key: 'events', at: 'end', into: { ...TODOS, args: { first: 5, limit } } }));
      await until(() => expect(text()).toBe(ALL));
      await until(() => expect(transport.sinks).toHaveLength(1));
      const asked = server.requests.length;
      transport.push({ id: 'e1', done: false });
      transport.push({ id: 'e2', done: false });
      await sleep(30);
      expect(text()).toBe(ALL);
      expect(server.requests.length).toBe(asked);
      expect(warn.mock.calls.filter((call) => String(call[0]).includes('bounded by first: 5'))).toHaveLength(1);
    });

    it('takes the event\'s object out of every list with remove: true, and the object whose ID the event is with a typename', async () => {
      const server = createServer();
      const deleted: OperationArtifact = {
        kind: 'subscription', name: 'DeletedSubscription', id: 'DeletedSubscription', document: 'subscription DeletedSubscription { todoDeleted }', entities: { Todo: { keys: ['id'], fields: [] } },
      };
      function Removing() {
        startSubscription()(changed, 'todoChanged', {}, undefined, { remove: true });
        startSubscription()(deleted, 'todoDeleted', {}, undefined, { remove: 'Todo' });
        return null;
      }
      // Each stream by its field.
      const streams = new Map<string, { next(value: unknown): void }>();
      const transport = subscriptionExchange({
        forwardSubscription: (request) => ({
          subscribe(sink: { next(value: unknown): void }) {
            const field = String(request.query).includes('todoDeleted') ? 'todoDeleted' : 'todoChanged';
            streams.set(field, sink);
            return { unsubscribe: () => void streams.delete(field) };
          },
        }),
      });
      start(server.client(cacheExchange, transport), h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Removing, { key: 'events' }));
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:o`));
      await until(() => expect(streams.size).toBe(2));
      const asked = server.requests.length;
      streams.get('todoChanged')!.next({ data: { todoChanged: { __typename: 'Todo', id: 't2', done: false } } });
      await until(() => expect(text()).toBe('t1:o t3:o t4:o t5:ofirst t1:o t3:o'));
      streams.get('todoDeleted')!.next({ data: { todoDeleted: 't3' } });
      await until(() => expect(text()).toBe('t1:o t4:o t5:ofirst t1:o t4:o'));
      await sleep(30);
      expect(server.requests.length).toBe(asked);
    });
  });

  // A stream's options are those of the render that opened it (and of the commits that show
  // it): an event of the previous variables' stream, arriving before its cleanup, does not
  // use the `refetch` option the new variables' render gave.
  for (const [label, exchange] of caches) {
    it(`an event of the previous variables' stream does not refetch with the new variables' option (${label})`, async () => {
      const server = createServer();
      const rooms = new Map<string, { next(value: unknown): void }>();
      const transport = subscriptionExchange({
        forwardSubscription: ({ variables }) => ({
          subscribe(sink: { next(value: unknown): void }) {
            rooms.set(String((variables as { room?: string })?.room), sink);
            return { unsubscribe: () => void rooms.delete(String((variables as { room?: string })?.room)) };
          },
        }),
      });
      const roomChanged: OperationArtifact = { ...changed, name: 'RoomChanged', id: 'RoomChanged', document: 'subscription RoomChanged($room: String!) { todoChanged(room: $room) { __typename id done } }' };
      function Room({ room }: { room: string }) {
        const event = startSubscription()(roomChanged, 'todoChanged', { room }, undefined, room === 'second' ? { refetch: ['Todo'] } : {}) as Todo | undefined;
        return h('p', null, `event ${event ? show([event]) : '-'}`);
      }
      const client = server.client(exchange(), transport);
      const todos = () => server.requests.filter((request) => request.operation === 'TodosQuery').length;
      start(client, h(Todos, { key: 'todos' }), h(Room, { key: 'room', room: 'first' }));
      await until(() => expect(text()).toBe(`${ALL}event -`));
      await until(() => expect(rooms.has('first')).toBe(true));
      const first = rooms.get('first')!;
      expect(todos()).toBe(1);
      view.render(app(client, [h(Todos, { key: 'todos' }), h(Room, { key: 'room', room: 'second' })]));
      // Before the first room's stream is cleaned up (Preact: after paint).
      first.next({ data: { todoChanged: { __typename: 'Todo', id: 't9', done: true } } });
      await until(() => expect(rooms.has('second')).toBe(true));
      await sleep(30);
      expect(todos()).toBe(1);
      expect(text()).toBe(`${ALL}event -`);
      // The second room's event uses its option.
      rooms.get('second')!.next({ data: { todoChanged: { __typename: 'Todo', id: 't9', done: true } } });
      await until(() => expect(todos()).toBe(2));
    });
  }

  for (const [label, exchange] of caches) {
    it(`a refreshed second page keeps the confirmed edit while page one is held (${label})`, async () => {
      const server = createServer();
      const pageOne = gate();
      const mutation = gate();
      const transport = events();
      const client = server.client(exchange(), transport.exchange);
      const screen = h(view.StrictMode, null, app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }), h(Events, { key: 'events' })]));
      view.render(screen);
      await until(() => expect(text()).toBe('feed t1:o t2:oevent -'));
      await until(() => expect(transport.sinks).toHaveLength(1));
      await seen.feed!.loadMore();
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:oevent -'));
      server.hold = ({ operation, variables, after }) => {
        if (operation === 'SetDoneOptimistic') return mutation.promise;
        if (operation === 'Feed_feedPagesQuery' && after && variables.after == null) return pageOne.promise;
      };
      const edited = seen.mutate(setDoneOptimistic, 'setDone', { id: 't3', done: true }, { optimistic: { id: 't3', done: true } });
      try {
        await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:oevent -'));
        mutation.release();
        await edited;
        if (label === 'document cache') {
          await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(2));
        }
        await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:oevent -'));
        await sleep(60);
        expect(text()).toBe('feed t1:o t2:o t3:x t4:oevent -');
      } finally {
        mutation.release();
        pageOne.release();
        await edited;
        view.unmount();
        await until(() => expect(transport.sinks).toHaveLength(0));
        await until(() => expect(overlayCount(client)).toBe(0));
      }
    });

    it(`keepPrevious: a mutation's result stays on the previous argument's data while the new one loads (${label})`, async () => {
      const server = createServer();
      const next = gate();
      server.hold = ({ operation, variables }) => (operation === 'TodosQuery' && variables.limit === 4 ? next.promise : undefined);
      const texts: string[] = [];
      function Kept({ limit }: { limit: number }) {
        const data = (bindings.startQuery as (artifact: OperationArtifact, variables: object, options: object) => { todos: Todo[] })(todosQuery, { limit }, { keepPrevious: true });
        texts.push(show(data.todos));
        return h('p', null, show(data.todos));
      }
      const client = server.client(exchange());
      const render = (limit: number) => view.render(app(client, [h(Kept, { key: 'kept', limit }), h(Mutator, { key: 'mutator' })]));
      try {
        render(3);
        await until(() => expect(text()).toBe('t1:o t2:o t3:o'));
        render(4);
        await until(() => expect(server.requests.some(({ variables }) => variables.limit === 4)).toBe(true));
        await seen.mutate(setDone, 'setDone', { id: 't1', done: true }, { refetch: false });
        await until(() => expect(text()).toBe('t1:x t2:o t3:o'));
        texts.length = 0;
        await sleep(60);
        next.release();
        await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o'));
        // Its answer predates the mutation: asked again (the staleness rule), and the overlay goes once that is in.
        await until(() => expect(overlayCount(client)).toBe(0), 1000);
        expect(text()).toBe('t1:x t2:o t3:o t4:o');
        expect(texts.filter((shown) => shown.includes('t1:o'))).toEqual([]);
      } finally {
        next.release();
      }
    });

    it(`a cold mount before any mutation makes one request (${label})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      run++;
      view.render(h(view.StrictMode, null, app(client, [h(Todos, { key: 'todos' })])));
      await until(() => expect(text()).toBe(ALL));
      await sleep(50);
      expect(server.requests.map(({ operation }) => operation)).toEqual(['TodosQuery']);
    });

    for (const mode of ['default', 'false', 'types'] as const) {
      for (const phase of ['mounted', 'unmounted', 'never mounted'] as const) {
        it(`one request for a ${phase} list after a mutation with ${mode} refetch (${label})`, async () => {
          run++;
          seen.mutate = undefined as unknown as Mutate;
          const server = createServer();
          const client = server.client(exchange());
          const render = (showList: boolean) => view.render(h(view.StrictMode, null, app(client, [
            h(Mutator, { key: 'mutator' }),
            ...(showList ? [h(Todos, { key: 'todos' })] : []),
          ])));
          render(phase !== 'never mounted');
          await until(() => expect(seen.mutate).toBeTypeOf('function'));
          if (phase !== 'never mounted') await until(() => expect(text()).toBe(ALL));
          if (phase === 'unmounted') {
            render(false);
            await until(() => expect(text()).toBe(''));
          }
          await seen.mutate(setDone, 'setDone', { id: 't1', done: true },
            mode === 'default' ? undefined : { refetch: mode === 'false' ? false : ['Todo'] });
          const requests = () => server.requests.filter(({ operation }) => operation === 'TodosQuery').map(({ after }) => after);
          const changed = 't1:x t2:o t3:o t4:o t5:o';
          if (phase === 'mounted') {
            await until(() => expect(text()).toBe(changed));
            await sleep(45);
            if (mode === 'types' || (mode === 'default' && label === 'document cache')) expect(requests()).toEqual([0, 1]);
            else if (label === 'Graphcache') expect(requests()).toEqual([0]);
            else expect([1, 2]).toContain(requests().length);
          } else {
            await sleep(45);
            expect(requests()).toEqual(phase === 'unmounted' ? [0] : []);
            render(true);
            await until(() => expect(text()).toBe(changed));
            await until(() => expect(requests()).toEqual(phase === 'unmounted' ? [0, 1] : [1]));
            await sleep(45);
            expect(requests()).toEqual(phase === 'unmounted' ? [0, 1] : [1]);
          }
        });
      }
    }

    // An exchange between the cache and the network that hands each answer on a task later, as
    // an auth, retry or persisted-queries exchange can: the answer still counts for its request,
    // sent after the mutation, and the list is not asked again (it was, once its body had been
    // read a task before the answer came out).
    for (const phase of ['unmounted', 'never mounted'] as const) {
      it(`one request for a ${phase} list after a mutation, its answer handed on a task late (${label})`, async () => {
        run++;
        seen.mutate = undefined as unknown as Mutate;
        const server = createServer();
        const late: Exchange = ({ forward }) => (operations$) =>
          pipe(forward(operations$), mergeMap((result) => fromPromise(new Promise<OperationResult>((resolve) => setTimeout(() => resolve(result), 0)))));
        const client = server.client(exchange(), late);
        const render = (showList: boolean) => view.render(h(view.StrictMode, null, app(client, [
          h(Mutator, { key: 'mutator' }),
          ...(showList ? [h(Todos, { key: 'todos' })] : []),
        ])));
        render(phase === 'unmounted');
        await until(() => expect(seen.mutate).toBeTypeOf('function'));
        if (phase === 'unmounted') {
          await until(() => expect(text()).toBe(ALL));
          render(false);
          await until(() => expect(text()).toBe(''));
        }
        await seen.mutate(setDone, 'setDone', { id: 't1', done: true });
        const requests = () => server.requests.filter(({ operation }) => operation === 'TodosQuery').map(({ after }) => after);
        const expected = phase === 'unmounted' ? [0, 1] : [1];
        await sleep(45);
        render(true);
        await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
        await until(() => expect(requests()).toEqual(expected));
        await sleep(45);
        expect(requests()).toEqual(expected);
      });
    }

    it(`a pending remove still hides an insert once it is confirmed (${label})`, async () => {
      const server = createServer();
      const addReply = gate(), removeReply = gate(), listReply = gate();
      server.hold = ({ operation, after }) => {
        if (operation === 'AddMutation') return addReply.promise;
        if (operation === 'DeleteMutation') return removeReply.promise;
        if (operation === 'TodosQuery' && after) return listReply.promise;
      };
      server.fail = ({ operation }) => operation === 'DeleteMutation';
      view.render(h(view.StrictMode, null, app(server.client(exchange()), [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })])));
      await until(() => expect(text()).toBe(ALL));
      const id = temporaryId();
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: [],
      });
      let removed: Promise<unknown> | undefined;
      try {
        await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
        removed = seen.mutate(deleteTodo, 'deleteTodo', { id }, { remove: { __typename: 'Todo', id }, refetch: false }).catch(error => error);
        await until(() => expect(text()).toBe(ALL));
        seen.texts = [];
        addReply.release();
        expect(await added).toMatchObject({ id: 't6' });
        await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
        await sleep(50);
        expect(seen.texts.filter((shown) => shown.includes('t6:o'))).toEqual([]);
      } finally {
        addReply.release();
        removeReply.release();
        listReply.release();
        await Promise.all([added, removed]);
      }
    });

    it(`a pending patch of an inserted object stays on the object the server returned for it (${label})`, async () => {
      const server = createServer();
      const addReply = gate(), patchReply = gate(), listReply = gate();
      server.hold = ({ operation, after }) => {
        if (operation === 'AddMutation') return addReply.promise;
        if (operation === 'SetDoneOptimistic') return patchReply.promise;
        if (operation === 'TodosQuery' && after) return listReply.promise;
      };
      server.fail = ({ operation }) => operation === 'SetDoneOptimistic';
      view.render(h(view.StrictMode, null, app(server.client(exchange()), [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })])));
      await until(() => expect(text()).toBe(ALL));
      const id = temporaryId();
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: [],
      });
      let patched: Promise<unknown> | undefined;
      try {
        await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
        patched = seen.mutate(setDoneOptimistic, 'setDone', { id, done: true }, { optimistic: { id, done: true }, refetch: false }).catch((error) => error);
        await until(() => expect(text()).toBe(`${id}:x ${ALL}`));
        seen.texts = [];
        addReply.release();
        expect(await added).toMatchObject({ id: 't6' });
        // The list's refetch is held: what shows of t6 is the insert's, with the pending patch.
        await until(() => expect(text()).toBe(`t6:x ${ALL}`));
        listReply.release();
        await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
        await until(() => expect(text()).toBe(`t6:x ${ALL}`));
        await sleep(50);
        expect(text()).toBe(`t6:x ${ALL}`);
        expect(seen.texts.filter((shown) => shown.includes('t6:o'))).toEqual([]);
        // The patch fails: taken back, t6 shows what the server has.
        patchReply.release();
        await patched;
        await until(() => expect(text()).toBe(`t6:o ${ALL}`));
      } finally {
        addReply.release();
        patchReply.release();
        listReply.release();
        await Promise.all([added, patched]);
      }
    });

    it(`hides an object a pending insert shows when a later mutation removes it (${label})`, async () => {
      const server = createServer();
      const add = gate(), del = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? add.promise : operation === 'DeleteMutation' ? del.promise : undefined);
      server.fail = ({ operation }) => operation === 'DeleteMutation';
      start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      const id = temporaryId();
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } } });
      let deleted: Promise<unknown> | undefined;
      try {
        await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
        deleted = seen.mutate(deleteTodo, 'deleteTodo', { id }, { remove: { __typename: 'Todo', id } }).catch((error) => error);
        await until(() => expect(text()).toBe(ALL));
        await sleep(30);
        expect(text()).toBe(ALL);
        // Not sent while the insert waits: the server knows the row by the key its answer gives.
        expect(server.requests.filter((request) => request.operation === 'DeleteMutation')).toEqual([]);
      } finally {
        add.release();
        await added;
      }
      try {
        await until(() => expect(server.requests.filter((request) => request.operation === 'DeleteMutation').map((request) => request.variables)).toEqual([{ id: 't6' }]));
        // Hidden under the server's key until the delete answers.
        expect(text()).toBe(ALL);
      } finally {
        del.release();
        await deleted;
      }
      // The delete failed: the inserted row, now the server's, shows again.
      await until(() => expect(text()).toBe(`t6:o ${ALL}`));
    });

    // Mutations apply in the order they were called: a removal that answered keeps hiding the row
    // while an insert of the same object called before it waits for its answer, also over data
    // from after the removal (the server ran both: it has no t6).
    for (const into of ['list', 'feed'] as const) {
      it(`a confirmed remove keeps hiding the row of an earlier insert still waiting for its answer (${into}, ${label})`, async () => {
        const server = createServer();
        const add = gate();
        server.hold = ({ operation }) => (operation === 'AddMutation' ? add.promise : undefined);
        const feed = into === 'feed';
        const client = start(server.client(exchange()), feed ? h(Feed, { key: 'feed' }) : h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
        const shown = (rows: string) => (feed ? `feed ${rows}` : rows);
        if (feed) {
          await until(() => expect(text()).toBe('feed t1:o t2:o'));
          void seen.feed!.loadMore();
          await until(() => expect(text()).toBe(shown('t1:o t2:o t3:o t4:o')));
        } else await until(() => expect(text()).toBe(ALL));
        const before = feed ? 't1:o t2:o t3:o t4:o' : ALL;
        // The key the server gives it, known when the call is made.
        const value = { __typename: 'Todo', id: 't6', done: false };
        const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
          insert: { into: feed ? { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' } : { parent: null, key: 'todos', type: 'Todo' }, value },
        });
        try {
          await until(() => expect(text()).toBe(shown(`t6:o ${before}`)));
          await until(() => expect(server.todos[0]?.id).toBe('t6'));
          const reads = feed ? 'Feed_feedPagesQuery' : 'TodosQuery';
          await seen.mutate(deleteTodo, 'deleteTodo', { id: 't6' }, { remove: { __typename: 'Todo', id: 't6' } });
          await until(() => expect(text()).toBe(shown(before)));
          seen.texts = [];
          // A read of the list now would settle nothing: what the server holds after both is known once the insert
          // answered too. Until then the removal hides the row the pending insert shows.
          await sleep(50);
          expect(text()).toBe(shown(before));
          expect(after(server, reads, 1)).toEqual([]);
          add.release();
          await added;
          // Then the list (the feed's page one) is read once, and has no t6.
          const pageOne = () => after(server, reads, 1).filter(({ variables }) => !feed || variables.after === null);
          await until(() => expect(pageOne()).toHaveLength(1));
          await until(() => expect(plain(client)).toBe(true));
          await sleep(50);
          expect(pageOne()).toHaveLength(1);
          expect(text()).toBe(shown(before));
          expect(seen.texts.filter((rows) => rows.includes('t6'))).toEqual([]);
        } finally {
          add.release();
          await added.catch(() => {});
        }
      });
    }

    it(`shows an end insert made while more pages were to load once the last page is in (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      // Held before the server runs it, so the pages loaded meanwhile do not have it.
      server.arrive = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
      start(server.client(exchange()), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:o'));
      const id = temporaryId();
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, {
        insert: { into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id, done: false }, at: 'end' },
        refetch: false,
      });
      try {
        expect(text()).toBe('feed t1:o t2:o');
        void seen.feed!.loadMore();
        await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o'));
        void seen.feed!.loadMore();
        await until(() => expect(seen.feed!.hasMore).toBe(false));
        await until(() => expect(text()).toBe(`feed ${ALL} ${id}:o`));
      } finally {
        hold.release();
        await added;
      }
    });

    it(`inserts into the list read with the call's argument values only, not another list of the same field (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
      const filtered = query('Filtered', 'query Filtered($limit: Int) { todos_filter: todos(limit: $limit) { __typename id done } }');
      function Filtered({ limit }: { limit: number }) {
        const data = startQuery(filtered, { limit }) as unknown as { todos_filter: Todo[] };
        return h('p', null, `[${show(data.todos_filter)}]`);
      }
      start(server.client(exchange()), h(Filtered, { key: 'one', limit: 1 }), h(Filtered, { key: 'two', limit: 2 }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('[t1:o][t1:o t2:o]'));
      const id = temporaryId();
      // What the compiler makes of `insert: { into: query.todos({ limit }) }` with limit 2.
      const into = { parent: null, key: 'todos_filter', type: 'Todo', args: { limit: 2 }, paths: ['limit', 'limit'] };
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into, value: { __typename: 'Todo', id, done: false } }, refetch: false });
      try {
        await until(() => expect(text()).toContain(id));
        expect(text()).toBe(`[t1:o][${id}:o t1:o t2:o]`);
      } finally {
        hold.release();
        await added;
      }
    });

    it(`inserts into the list a fragment read with the call's argument values only, not another one with the same response key (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
      // Two components read todos({ limit }) through a fragment: the same response key, each
      // query with its own variable for the fragment's argument.
      const first = query('FirstFragmented', 'query FirstFragmented($limit_a: Int) { ...List_a } fragment List_a on Query { todos_list: todos(limit: $limit_a) { __typename id done } }');
      const second = query('SecondFragmented', 'query SecondFragmented($limit_b: Int) { ...List_b } fragment List_b on Query { todos_list: todos(limit: $limit_b) { __typename id done } }');
      function Fragmented({ artifact, variables }: { artifact: OperationArtifact; variables: object }) {
        const data = startQuery(artifact, variables) as unknown as { todos_list: Todo[] };
        return h('p', null, `[${show(data.todos_list)}]`);
      }
      start(server.client(exchange()),
        h(Fragmented, { key: 'one', artifact: first, variables: { limit_a: 1 } }),
        h(Fragmented, { key: 'two', artifact: second, variables: { limit_b: 2 } }),
        h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('[t1:o][t1:o t2:o]'));
      const id = temporaryId();
      // What the compiler makes of `insert: { into: query.todos({ limit }) }` with limit 2, where a fragment reads the list.
      const into = { parent: null, key: 'todos_list', type: 'Todo', args: { limit: 2 }, fields: ['limit'] };
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into, value: { __typename: 'Todo', id, done: false } }, refetch: false });
      try {
        await until(() => expect(text()).toContain(id));
        expect(text()).toBe(`[t1:o][${id}:o t1:o t2:o]`);
      } finally {
        hold.release();
        await added;
      }
    });

    it(`does not ask the network for a stale query whose request policy is cache-only (${label})`, async () => {
      const server = createServer();
      server.requestPolicy = 'cache-only';
      const client = server.client(exchange());
      await client.query(toDocument(firstQuery), { limit: run + 3 }, { requestPolicy: 'network-only' }).toPromise();
      start(client, h(First, { key: 'first' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('first t1:o t2:o'));
      view.render(app(client, [h(Mutator, { key: 'mutator' })]));
      await until(() => expect(text()).toBe(''));
      await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
      view.render(app(client, [h(First, { key: 'first' })]));
      await until(() => expect(text()).toMatch(/first t1:[ox] t2:o/));
      await quiet();
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery')).toHaveLength(1);
    });

    it(`asks again for a preload whose request was sent before a patch and answered after it (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.hold = ({ operation, after }) => (operation === 'FirstQuery' && !after ? hold.promise : undefined);
      const client = server.client(exchange());
      start(client, h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      const preload = connect(client).preload({ artifact: firstQuery, arity: 0, variables: () => [{ limit: run + 2 }, undefined], read: (data: unknown) => data });
      try {
        await until(() => expect(server.requests.some(({ operation }) => operation === 'FirstQuery')).toBe(true));
        await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
        await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
      } finally {
        hold.release();
        await preload;
      }
      view.render(app(client, [h(Todos, { key: 'todos' }), h(First, { key: 'first' })]));
      await until(() => expect(text()).toContain('first t1:x t2:o'));
      await until(() => expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([0, 1]));
      await quiet();
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([0, 1]);
    });

    // urql sends a request for a key that has one in flight once the cache handed out a result
    // for it, as Graphcache does when a mutation's result changes the key's data. The document
    // cache gives each answer the operation that asked for it.
    it.skipIf(label === 'document cache')(`counts an answer as new as the request it answers when two requests for a query overlap a patch (${label})`, async () => {
      const server = createServer();
      const older = gate(), newer = gate();
      const held: number[] = [];
      let holding = false;
      server.hold = ({ operation }, number) => {
        if (operation !== 'TodosQuery' || held.length >= 2 || !holding) return undefined;
        held.push(number);
        return held.length === 1 ? older.promise : newer.promise;
      };
      // The newer request fails: only the older one's answer, from before the patch, is shown.
      server.fail = ({ operation }) => operation === 'TodosQuery' && held.length === 2 && server.requests.length === held[1];
      // The network's answers of the query, as they come back to the cache.
      let answered = 0;
      const client = server.client(exchange(), mapExchange({ onResult: (result) => void (result.operation.kind === 'query' && answered++) }));
      start(client, h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      // A first patch: from here on requests carry when they went out.
      await seen.mutate(setDone, 'setDone', { id: 't5', done: false }, { refetch: false });
      const limit = run;
      holding = true;
      const first = client.query(toDocument(todosQuery), { limit }, { requestPolicy: 'network-only' }).toPromise();
      await until(() => expect(held).toHaveLength(1));
      let second: Promise<unknown> | undefined;
      try {
        // The older request read t1 on the server before this mutation set it; the newer one goes out after.
        await seen.mutate(setDone, 'setDone', { id: 't1', done: true }, { refetch: false });
        const requests = server.requests.length;
        second = client.query(toDocument(todosQuery), { limit }, { requestPolicy: 'network-only' }).toPromise();
        await until(() => expect(held).toHaveLength(2));
        expect(server.requests.length).toBe(requests + 1);
        const before = answered;
        older.release();
        // Its answer is in. With afterCacheExchange() (normalizedCache()) it is dropped, as older than the newer request on its
        // way: `first` resolves with the newer request's answer, released below.
        await until(() => expect(answered).toBe(before + 1));
        await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
        await sleep(20);
        // The older answer does not take back the mutation's result.
        expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
      } finally {
        older.release();
        newer.release();
        await first;
        await second;
      }
      holding = false;
      await sleep(50);
      // What is shown predates the patch: a view that mounts asks the network again.
      const before = server.requests.filter(({ operation }) => operation === 'TodosQuery').length;
      view.render(app(client, [h(Mutator, { key: 'mutator' })]));
      await until(() => expect(text()).toBe(''));
      view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
      await until(() => expect(server.requests.filter(({ operation }) => operation === 'TodosQuery')).toHaveLength(before + 1));
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    });

    it(`keeps an event that came after the server ran a mutation over that mutation's late reply (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      const transport = events();
      server.hold = ({ operation }) => (operation === 'SetDoneOptimistic' ? hold.promise : undefined);
      const client = server.client(exchange(), transport.exchange);
      start(client, h(Todos, { key: 'todos' }), h(Events, { key: 'events' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(`${ALL}event -`));
      await until(() => expect(transport.sinks).toHaveLength(1));
      const mutation = seen.mutate(setDoneOptimistic, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true }, refetch: false });
      try {
        await until(() => expect(server.todos[0]!.done).toBe(true));
        await until(() => expect(text()).toContain('t1:x'));
        server.todos[0]!.done = false;
        transport.push({ id: 't1', done: false });
        await until(() => expect(text()).toBe(`${ALL}event t1:o`));
        seen.texts = [];
      } finally {
        hold.release();
        await mutation;
      }
      await sleep(80);
      expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
      expect(text()).toBe(`${ALL}event t1:o`);
    });

    it(`shows a removed object again and reports the failure through useAction (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.hold = ({ operation }) => (operation === 'DeleteMutation' ? hold.promise : undefined);
      server.fail = ({ operation }) => operation === 'DeleteMutation';
      let runAction!: () => Promise<unknown>;
      const { useAction } = bindings as unknown as { useAction(fn: () => Promise<unknown>): [() => Promise<unknown>, boolean, Error | undefined] };
      function Action() {
        const mutate = startMutation();
        const [action, pending, error] = useAction(() => mutate(deleteTodo, 'deleteTodo', { id: 't2' }, { remove: { __typename: 'Todo', id: 't2' }, refetch: false }));
        runAction = action;
        return h('p', null, pending ? 'pending' : error ? 'error' : 'idle');
      }
      start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Action, { key: 'action' }));
      await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:oidle`));
      const finished = runAction();
      try {
        await until(() => expect(text()).toBe('t1:o t3:o t4:o t5:ofeed t1:opending'));
        expect(seen.feed!.hasMore).toBe(true);
      } finally {
        hold.release();
      }
      expect(await finished).toBeUndefined();
      await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:oerror`));
    });

    it(`asks the network once for data server rendering restored from before a patch (${label})`, async () => {
      const server = createServer();
      const rendering = ssrExchange({ isClient: false });
      await server.client(exchange(), rendering).query(toDocument(firstQuery), { limit: run + 3 }).toPromise();
      const restored = ssrExchange({ isClient: true, initialState: rendering.extractData() });
      const client = server.client(exchange(), restored);
      await (connect(client).mutation as unknown as Mutate)(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
      start(client, h(First, { key: 'first' }));
      await until(() => expect(text()).toBe('first t1:x t2:o'));
      await until(() => expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([0, 1]));
      await quiet();
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([0, 1]);
    });

    it(`gives a nested object of an inserted value the typename the compiler writes in it (${label})`, async () => {
      const server = createServer();
      for (const todo of server.todos) todo.author = { id: 'u1', name: 'Ada' };
      const hold = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
      function Typenames() {
        const data = startQuery(authorsQuery, { limit: run }) as unknown as { todos: { id: string; author: { __typename: string; name: string } }[] };
        return h('p', null, data.todos.map(({ id, author }) => `${id}:${author.__typename}:${author.name}`).join(' '));
      }
      start(server.client(exchange()), h(Typenames, { key: 'names' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toContain('t1:User:Ada'));
      const id = temporaryId();
      // `value: { id, done: false, author: { id: 'u2', name: 'Bea' } }`, compiled.
      const value = { __typename: 'Todo', id, done: false, author: { __typename: 'User', id: 'u2', name: 'Bea' } };
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value } });
      try {
        await until(() => expect(text()).toContain(`${id}:User:Bea`));
      } finally {
        hold.release();
        await added;
      }
    });

    it(`shows the inserted object once, as the server returned it, when a refetch brought it in while the insert ran (${label})`, async () => {
      const server = createServer();
      const hold = gate(), refreshed = gate();
      server.hold = ({ operation, after }) => (operation === 'AddMutation' ? hold.promise : operation === 'TodosQuery' && after ? refreshed.promise : undefined);
      let target: unknown;
      function List() {
        const data = startQuery(todosQuery, { limit: run });
        target = data;
        return h('p', null, show(data.todos));
      }
      start(server.client(exchange()), h(List, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      const id = temporaryId();
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } }, refetch: false });
      try {
        await until(() => expect(server.todos[0]!.id).toBe('t6'));
        await (bindings as unknown as { refetch(target: unknown): Promise<void> }).refetch(target);
        hold.release();
        await added;
        await until(() => expect(text()).toBe(`t6:o ${ALL}`));
        await sleep(40);
        expect(text()).toBe(`t6:o ${ALL}`);
      } finally {
        hold.release();
        refreshed.release();
        await added;
      }
    });

    it(`patches a field without touching fields of the same object read with arguments (${label})`, async () => {
      const server = createServer();
      const withNotes = query('WithNotes', 'query WithNotes($limit: Int) { todos(limit: $limit) { __typename id done en: note(locale: "en") fr: note(locale: "fr") } }');
      function Notes() {
        const data = startQuery(withNotes, { limit: run }) as unknown as { todos: { id: string; done: boolean; en: string; fr: string }[] };
        return h('p', null, data.todos[0] && JSON.stringify(data.todos[0]));
      }
      const shows = (done: boolean, note: boolean) => expect(text()).toBe(JSON.stringify({ __typename: 'Todo', id: 't1', done, en: `en:${note}`, fr: `fr:${note}` }));
      start(server.client(exchange()), h(Notes, { key: 'notes' }), h(Mutator, { key: 'mutator' }));
      await until(() => shows(false, false));
      await seen.mutate(setDone, 'setDone', { id: 't1', done: true });
      if (label === 'document cache') await until(() => shows(true, true));
      else {
        // Graphcache refetches nothing by type: the patched field shows, the others stay.
        await until(() => shows(true, false));
        await sleep(80);
        shows(true, false);
        expect(after(server, 'WithNotes', 1)).toHaveLength(0);
      }
    });

    it(`inserts a value made with mock() (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
      start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      const id = temporaryId();
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: mock({ __typename: 'Todo', id, done: false }) } });
      try {
        await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
      } finally {
        hold.release();
        await added;
      }
    });

    it(`takes back a payload wrapper's patch when its result is null, keeping an overlapping edit (${label})`, async () => {
      const server = createServer();
      const first = gate(), second = gate();
      server.hold = ({ operation }) => (operation === 'SaveMutation' ? first.promise : operation === 'SetDoneOptimistic' ? second.promise : undefined);
      const client = server.client(exchange());
      start(client, h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
      server.locked.add('t1');
      const saved = seen.mutate(saveTodo, 'saveTodo', { id: 't1', done: true, other: 'none' }, { optimistic: { todo: { id: 't1', done: true } } });
      server.arrive = ({ operation }) => (operation === 'SetDoneOptimistic' ? second.promise : undefined);
      const edited = (connect(client).mutation as unknown as Mutate)(setDoneOptimistic, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
      const patched = 't1:x t2:o t3:o t4:o t5:ofirst t1:x t2:ofeed t1:x t2:o';
      try {
        await until(() => expect(text()).toBe(patched));
        first.release();
        expect(await saved).toMatchObject({ todo: null });
        await until(() => expect(text()).toBe(patched));
        await sleep(30);
        expect(text()).toBe(patched);
      } finally {
        server.locked.delete('t1');
        first.release();
        second.release();
        await Promise.all([saved, edited]);
      }
      await until(() => expect(plain(client)).toBe(true));
      expect(text()).toBe(patched);
    });

    for (const firstFails of [false, true]) {
      for (const newerFirst of [false, true]) {
        it(`settles two overlapping edits when the ${firstFails ? 'first' : 'second'} fails and the ${newerFirst ? 'newer' : 'older'} replies first (${label})`, async () => {
          const server = createServer();
          const first = gate(), second = gate();
          server.hold = ({ operation, variables }) => (operation === 'SetDoneOptimistic' ? (variables.done === true ? first.promise : second.promise) : undefined);
          server.fail = ({ operation, variables }) => operation === 'SetDoneOptimistic' && variables.done === firstFails;
          const client = server.client(exchange());
          start(client, h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
          const older = seen.mutate(setDoneOptimistic, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } }).catch((error) => error);
          await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofeed t1:x t2:o'));
          const newer = seen.mutate(setDoneOptimistic, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: false } }).catch((error) => error);
          try {
            await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
            if (newerFirst) {
              second.release();
              await newer;
              first.release();
            } else {
              first.release();
              await older;
              second.release();
            }
            const settled = await Promise.all([older, newer]);
            expect(settled.filter((result) => result instanceof Error)).toHaveLength(1);
            await until(() => expect(plain(client)).toBe(true));
            expect(text()).toBe(firstFails ? `${ALL}feed t1:o t2:o` : 't1:x t2:o t3:o t4:o t5:ofeed t1:x t2:o');
          } finally {
            first.release();
            second.release();
            await Promise.all([older, newer]);
          }
        });
      }
    }

    for (const fails of [false, true]) {
      it(`settles a typed patch of two objects when the mutation ${fails ? 'fails' : 'succeeds'} (${label})`, async () => {
        const server = createServer();
        const hold = gate();
        server.arrive = ({ operation }) => (operation === 'ArchiveMutation' ? hold.promise : undefined);
        server.fail = ({ operation }) => fails && operation === 'ArchiveMutation';
        const client = server.client(exchange());
        start(client, h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
        const done = seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: [{ __typename: 'Todo', id: 't1', done: true }, { __typename: 'Todo', id: 't2', done: true }] }).catch((error) => error);
        const both = 't1:x t2:x t3:o t4:o t5:ofirst t1:x t2:xfeed t1:x t2:x';
        try {
          await until(() => expect(text()).toBe(both));
          if (!fails) server.todos[1]!.done = true;
        } finally {
          hold.release();
          await done;
        }
        await until(() => expect(plain(client)).toBe(true));
        await until(() => expect(text()).toBe(fails ? `${ALL}first t1:o t2:ofeed t1:o t2:o` : both));
        if (!fails) expect(server.requests.filter(({ after }) => after).map(({ operation }) => operation).sort()).toEqual(['Feed_feedPagesQuery', 'FirstQuery', 'TodosQuery']);
      });
    }

    // With afterCacheExchange() (connect() adds it): the failed request's answer has no data, and is not what the cache holds to show.
    // normalizedCache() holds it already: once, on the document cache.
    for (const behind of label === 'document cache' ? [false, true] : [false]) {
      it(`asks again on the next mount when the request for a stale query failed (${label}${behind ? ', afterCacheExchange()' : ''})`, async () => {
        const server = createServer();
        const client = server.client(exchange(), ...(behind ? [afterCacheExchange()] : []));
        start(client, h(First, { key: 'first' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('first t1:o t2:o'));
        const unmount = () => view.render(app(client, [h(Mutator, { key: 'mutator' })]));
        unmount();
        await until(() => expect(text()).toBe(''));
        await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
        server.fail = ({ operation }) => operation === 'FirstQuery';
        view.render(app(client, [h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
        await until(() => expect(after(server, 'FirstQuery', 1)).toHaveLength(1));
        await until(() => expect(text()).toBe('first t1:o t2:o'));
        await sleep(60);
        expect(text()).toBe('first t1:o t2:o');
        unmount();
        await until(() => expect(text()).toBe(''));
        server.fail = () => false;
        view.render(app(client, [h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
        await until(() => expect(text()).toBe('first t1:x t2:o'));
        await until(() => expect(after(server, 'FirstQuery', 1)).toHaveLength(2));
        await sleep(70);
        expect(after(server, 'FirstQuery', 1)).toHaveLength(2);
      });
    }

    it(`asks a detail screen of the object a mutation removes again, once (${label})`, async () => {
      const server = createServer();
      const client = start(server.client(exchange()), h(Detail, { key: 'detail', id: 't1' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('detail t1:o'));
      await seen.mutate(deleteTodo, 'deleteTodo', { id: 't1' }, { remove: { __typename: 'Todo', id: 't1' } });
      await until(() => expect(text()).toBe('detail gone'));
      await until(() => expect(plain(client)).toBe(true));
      await sleep(60);
      expect(after(server, 'TodoQuery', 1)).toHaveLength(1);
    });

    it(`leaves a detail screen of the removed object alone with refetch: false (${label})`, async () => {
      const server = createServer();
      start(server.client(exchange()), h(Detail, { key: 'detail', id: 't1' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('detail t1:o'));
      await seen.mutate(deleteTodo, 'deleteTodo', { id: 't1' }, { remove: { __typename: 'Todo', id: 't1' }, refetch: false });
      await sleep(60);
      expect(after(server, 'TodoQuery', 1)).toEqual([]);
    });

    for (const [change, run, shown, cursors] of [
      ['a removal from page one', () => seen.mutate(deleteTodo, 'deleteTodo', { id: 't1' }, { remove: { __typename: 'Todo', id: 't1' } }), 'feed t2:o t3:o t4:o t5:o', [null, 't3']],
      [
        'an insert at the start',
        () => seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id: temporaryId(), done: false } } }),
        'feed t6:o t1:o t2:o t3:o t4:o t5:o',
        [null, 't1', 't3'],
      ],
    ] as const) {
      // (Into a `{ previous }` feed the insert is an append, and asks nothing.)
      it.skipIf(mirrored && change.startsWith('an insert'))(`asks each page of a cursor feed once after ${change}, with the cursor of the page before it (${label})`, async () => {
        const server = createServer();
        const client = start(server.client(exchange()), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('feed t1:o t2:o'));
        await seen.feed!.loadMore();
        await seen.feed!.loadMore();
        await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o t5:o'));
        await run();
        await until(() => expect(text()).toBe(shown));
        await until(() => expect(plain(client)).toBe(true));
        await sleep(80);
        expect(after(server, 'Feed_feedPagesQuery', 1).map(({ variables }) => variables.after)).toEqual(cursors);
      });
    }

    // (Into a `{ previous }` feed an insert at the start is an append, and asks nothing.)
    it.skipIf(mirrored)(`asks the pages after page one once after an insert at the start, when the server put the row elsewhere and page one has the same members (${label})`, async () => {
      const server = createServer();
      const add = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? add.promise : undefined);
      start(server.client(exchange()), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:o'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o t5:o'));
      const added = seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id: temporaryId(), done: false } } });
      await until(() => expect(server.todos[0]?.id).toBe('t6'));
      // The server's list has the new row at its end: page one comes back as it was.
      server.todos.push(server.todos.shift()!);
      add.release();
      await added;
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o t5:o t6:o'));
      await sleep(80);
      expect(after(server, 'Feed_feedPagesQuery', 1).map(({ variables }) => variables.after)).toEqual([null, 't2', 't4']);
    });

    // (Into a `{ previous }` feed an insert at the start is an append, and asks nothing.)
    it.skipIf(mirrored)(`two instances of a feed show an insert at the start, page one held after the mutation, and ask each page once (${label})`, async () => {
      const server = createServer();
      const pageOne = gate();
      server.hold = ({ operation, variables, after }) => (operation === 'Feed_feedPagesQuery' && variables.after === null && after > 0 ? pageOne.promise : undefined);
      const feeds: Record<string, Pages<Connection>> = {};
      function Twin({ name }: { name: string }) {
        const feed = (startPages as (...args: unknown[]) => Pages<Connection>)(
          feedQuery,
          (after: string | null = null) => [{ first: 2, after }, after],
          (data: unknown) => (data as { todoPages: Connection }).todoPages,
          (page: unknown) => ((page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined),
        );
        feeds[name] = feed;
        return h('p', null, `${name} ${show(feed.pages.flatMap((page) => page.edges).map((edge) => edge.node))}`);
      }
      start(server.client(exchange()), h(Twin, { key: 'a', name: 'a' }), h(Twin, { key: 'b', name: 'b' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('a t1:o t2:ob t1:o t2:o'));
      await feeds.a!.loadMore();
      await feeds.b!.loadMore();
      await until(() => expect(text()).toBe('a t1:o t2:o t3:o t4:ob t1:o t2:o t3:o t4:o'));
      try {
        await seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { feed: feeds.a, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id: temporaryId(), done: false } } });
        await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(1));
        pageOne.release();
        await until(() => expect(text()).toBe('a t6:o t1:o t2:o t3:ob t6:o t1:o t2:o t3:o'));
        await sleep(80);
        expect(after(server, 'Feed_feedPagesQuery', 1).map(({ variables }) => variables.after)).toEqual([null, 't1']);
      } finally {
        pageOne.release();
      }
    });

    it(`asks the network exactly once for a query that mounts again after a patch (${label})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      start(client, h(First, { key: 'first' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('first t1:o t2:o'));
      view.render(app(client, [h(Mutator, { key: 'mutator' })]));
      await until(() => expect(text()).toBe(''));
      await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
      view.render(app(client, [h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
      await until(() => expect(text()).toBe('first t1:x t2:o'));
      await until(() => expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([0, 1]));
      await sleep(60);
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([0, 1]);
    });

    it(`gives an end insert into a fully loaded feed the last edge's cursor, stable, and takes it back in place (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.arrive = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
      server.fail = ({ operation }) => operation === 'AddMutation';
      const client = start(server.client(exchange()), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:o'));
      void seen.feed!.loadMore();
      await until(() => expect(seen.feed!.pages).toHaveLength(2));
      void seen.feed!.loadMore();
      await until(() => expect(text()).toBe(`feed ${ALL}`));
      const original = seen.feed!.pages;
      expect(seen.feed!.hasMore).toBe(false);
      const id = temporaryId();
      const done = seen.mutate(addTodo, 'addTodo', { text: 'a' }, { insert: { into: { feed: seen.feed, edge: 'TodoEdge', type: 'Todo' }, value: { __typename: 'Todo', id, done: false }, at: 'end' } }).catch((error) => error);
      try {
        await until(() => expect(text()).toBe(`feed ${ALL} ${id}:o`));
        const edge = seen.feed!.pages.at(-1)!.edges.at(-1)!;
        expect(edge.cursor).toBe(original.at(-1)!.edges.at(-1)!.cursor);
        expect(seen.feed!.pages[0]).toBe(original[0]);
        view.render(app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })]));
        await sleep(30);
        expect(seen.feed!.pages.at(-1)!.edges.at(-1)!.cursor).toBe(edge.cursor);
      } finally {
        hold.release();
        await done;
      }
      await until(() => expect(text()).toBe(`feed ${ALL}`));
      expect(seen.feed!.hasMore).toBe(false);
      expect(seen.feed!.pages).toHaveLength(3);
    });

    it(`takes back a payload wrapper's patch when its result holds another object, and patches with that one (${label})`, async () => {
      const server = createServer();
      const hold = gate();
      server.arrive = ({ operation }) => (operation === 'SaveMutation' ? hold.promise : undefined);
      const client = start(server.client(exchange()), h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
      server.locked.add('t1');
      const saved = seen.mutate(saveTodo, 'saveTodo', { id: 't1', done: true, other: 't2' }, { optimistic: { todo: { id: 't1', done: true } } });
      try {
        await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofirst t1:x t2:ofeed t1:x t2:o'));
        server.todos[1]!.done = true;
      } finally {
        hold.release();
        await saved;
      }
      await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:ofirst t1:o t2:xfeed t1:o t2:x'));
      await until(() => expect(plain(client)).toBe(true));
    });

    it(`refreshes a feed with more pages after an end insert succeeded, refetch: [] included (${label})`, async () => {
      const server = createServer();
      start(server.client(exchange()), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:o'));
      expect(seen.feed!.hasMore).toBe(true);
      const value = { __typename: 'Todo', id: temporaryId(), done: false };
      await seen.mutate(addTodo, 'addTodo', { text: 'a' }, { insert: { into: { feed: seen.feed, edge: 'TodoEdge', type: 'Todo' }, value, at: 'end' }, refetch: [] });
      await until(() => expect(text()).toBe('feed t6:o t1:o'));
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(1));
      await sleep(70);
      expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(1);
    });

    it(`patches two queries and a loaded feed with one subscription event, requesting nothing (${label})`, async () => {
      const server = createServer();
      const transport = events();
      start(server.client(exchange(), transport.exchange), h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Feed, { key: 'feed' }), h(Events, { key: 'events' }));
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:oevent -`));
      await until(() => expect(transport.sinks).toHaveLength(1));
      transport.push({ id: 't1', done: true });
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofirst t1:x t2:ofeed t1:x t2:oevent t1:x'));
      await sleep(50);
      for (const operation of ['TodosQuery', 'FirstQuery', 'Feed_feedPagesQuery']) {
        expect(server.requests.filter((request) => request.operation === operation)).toHaveLength(1);
      }
    });

    it(`asks the network once for each of two queries and a feed that mount again after a patch (${label})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      const children = [h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })];
      start(client, ...children);
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
      view.render(app(client, [h(Mutator, { key: 'mutator' })]));
      await until(() => expect(text()).toBe(''));
      await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
      view.render(app(client, children));
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofirst t1:x t2:ofeed t1:x t2:o'));
      const asked = (operation: string) => server.requests.filter((request) => request.operation === operation).map(({ after }) => after);
      for (const operation of ['TodosQuery', 'FirstQuery', 'Feed_feedPagesQuery']) await until(() => expect(asked(operation), operation).toEqual([0, 1]));
      // Once: nothing more comes.
      await sleep(30);
      for (const operation of ['TodosQuery', 'FirstQuery', 'Feed_feedPagesQuery']) expect(asked(operation), operation).toEqual([0, 1]);
    });

    // The staleness check runs a task after a view registers (a layout effect); a feed
    // starts its requests in a passive effect, which Preact runs after a frame: the check
    // finds it not active yet, and leaves the key to the check after its subscription opens.
    // Forced here: every frame is the test's to paint, and none is painted from before the
    // feed mounts again until after that check ran (a frame left pending from before ran the
    // feed's effects early; under load it had been painted already, and the feed waited for
    // one the test never painted). While the feed's request is on its way, more frames and
    // checks come: it asks once.
    it(`asks the network once for a feed that mounts again after a patch before a frame is painted (${label})`, async () => {
      const server = createServer();
      const client = server.client(exchange());
      const children = [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })];
      const asked = () => server.requests.filter((request) => request.operation === 'Feed_feedPagesQuery').map(({ after }) => after);
      const answer = gate();
      server.hold = (request) => (request.operation === 'Feed_feedPagesQuery' && request.after >= 1 ? answer.promise : undefined);
      // A task: the checks queued before it ran (see `checkSoon` in optimistic.ts).
      const task = () => new Promise((resolve) => setTimeout(resolve, 0));
      const frames = view.frames?.();
      try {
        // No frame of a test before this one is left: each test's frames run when it ends (preact-frames.ts).
        start(client, ...children);
        await until(() => expect(text()).toBe('feed t1:o t2:o'));
        frames?.paint();
        view.render(app(client, [h(Mutator, { key: 'mutator' })]));
        await until(() => expect(text()).toBe(''));
        await seen.mutate(archive, 'archive', { id: 't1' }, { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false });
        frames?.paint();
        view.render(app(client, children));
        await until(() => expect(text()).toBe('feed t1:o t2:o'));
        await task();
        // No frame yet: the feed is not active, and has asked nothing (React ran its effects).
        if (frames) expect(asked()).toEqual([0]);
        frames?.paint();
        await until(() => expect(asked()).toEqual([0, 1]));
        // While its request is on its way: more frames, and the checks they queue.
        for (let round = 0; round < 2; round++) {
          frames?.paint();
          await task();
        }
        expect(asked()).toEqual([0, 1]);
        answer.release();
        await until(() => expect(text()).toBe('feed t1:x t2:o'));
        frames?.paint();
        await task();
      } finally {
        answer.release();
        frames?.release();
      }
      expect(asked()).toEqual([0, 1]);
    });
  }

  for (const exchange of ['document cache', 'Graphcache'] as const) {
    it(`asks the feed an insert goes into, and leaves a detail view of another todo alone (${exchange})`, async () => {
      const server = createServer();
      const client = start(server.client(exchange === 'Graphcache' ? graphcache() : cacheExchange), h(Feed, { key: 'feed' }), h(Detail, { key: 'detail', id: 't5' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:odetail t5:o'));
      // Preact runs a mount's effects after the next frame: the views register then.
      await painted();
      const log = requestLog(client);
      await seen.mutate(addTodo, 'addTodo', { text: 'new' }, { insert: { into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id: temporaryId(), done: false } } });
      // A `{ previous }` feed: the insert goes at the end of its list (where the forward feed's
      // start is), and tactiql asks nothing of it (see `Inserted.quiet`). Graphcache asks again
      // all the same: it lets go of the lists of a type a mutation returns a new object of.
      const appended = mirrored && exchange === 'document cache';
      await until(() => expect(text()).toBe(appended ? 'feed t6:o t1:o t2:odetail t5:o' : 'feed t6:o t1:odetail t5:o'));
      await sleep(80);
      // The feed: the server decides where the todo goes. The detail holds none of the result's
      // objects; with Graphcache tactiql asks it after an insert, as before.
      expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(appended ? 0 : 1);
      expect(after(server, 'TodoQuery', 1)).toHaveLength(exchange === 'Graphcache' ? 1 : 0);
      const mutation = log.find((entry) => entry.kind === 'mutation')!;
      expect(mutation.skipped).toEqual(exchange === 'Graphcache' ? undefined : [
        ...(appended ? [{ operation: 'Feed_feedPagesQuery', variables: { after: null, first: 2 }, rule: 'appended at the end of a { previous } feed' }] : []),
        { operation: 'TodoQuery', variables: { id: 't5' }, rule: 'holds none of its objects' },
      ]);
      log.stop();
    });
  }

  describe('a feed under the refetch rule', () => {
    /** The feed with three pages loaded: t1 t2, t3 t4, t5. */
    const loaded = async (exchange: typeof cacheExchange, props: { ruled?: boolean | OperationArtifact; stableUnder?: string[] }) => {
      const server = createServer();
      const client = start(server.client(exchange), h(Feed, { key: 'feed', ...props }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:o'));
      void seen.feed!.loadMore();
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o'));
      void seen.feed!.loadMore();
      await until(() => expect(text()).toBe(`feed ${ALL}`));
      // Preact runs a mount's effects after the next frame: the views register then.
      await painted();
      return { server, client, log: requestLog(client) };
    };
    const pages = (log: ReturnType<typeof requestLog>) => log.filter((entry) => entry.operation === 'Feed_feedPagesQuery' && entry.kind === 'page');
    const skippedPages = (log: ReturnType<typeof requestLog>) =>
      (log.find((entry) => entry.kind === 'mutation')!.skipped ?? []).filter((entry) => entry.operation === 'Feed_feedPagesQuery').map((entry) => `${(entry.variables as { after: string | null }).after} ${entry.rule}`);

    it('leaves the pages alone when the result changes only a field the feed names in stableUnder, of an item it holds', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:o t5:o'));
      await sleep(80);
      expect(after(server, 'Feed_feedPagesQuery', 1)).toEqual([]);
      expect(skippedPages(log)).toEqual(['null holds none of its objects', 't2 patched', 't4 holds none of its objects']);
      // refetch(feed) asks every page, as before.
      log.clear();
      await (bindings as unknown as { refetch(target: unknown): Promise<void> }).refetch(seen.feed);
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      log.stop();
    });

    it('asks every page without stableUnder, and says why', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true });
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:o t5:o'));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(['list of Todo', 'list of Todo', 'list of Todo']);
      log.stop();
    });

    it('asks every page when the result changes a field not in stableUnder, or has an item the feed does not hold', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      // The text may decide the order: the feed shows none of it, and does not say it is stable.
      await seen.mutate(rename, 'rename', { id: 't3', text: 'renamed' });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(Array(3).fill('list of Todo (Todo.text is not in stableUnder)'));
      await sleep(80);
      // A new todo, without an insert: it may belong in the feed.
      log.clear();
      await seen.mutate(addTodo, 'addTodo', { text: 'new' });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 2)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(Array(3).fill('list of Todo (Todo t6 is not in the feed)'));
      log.stop();
    });

    it('asks every page when the mutation returns an item it holds with only its key: it can have changed it', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      await seen.mutate(setDoneKeyOnly, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(Array(3).fill('list of Todo (Todo t3 is returned with only its key)'));
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:o t5:o'));
      log.stop();
    });

    it('compares the result with the server\'s last answer, not with the optimistic value on screen: a field it shows outside stableUnder asks every page', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['text'] });
      // The value guessed what the server answers: on screen the item already has it.
      await seen.mutate(setDoneOptimistic, 'setDone', { id: 't3', done: true }, { optimistic: { id: 't3', done: true } });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(Array(3).fill('list of Todo (Todo.done is not in stableUnder)'));
      log.stop();
    });

    it('never takes a field the feed is paged by as stable: the server filters by it', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: feedByDone, stableUnder: ['done'] });
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(Array(3).fill('list of Todo (the feed is paged by done)'));
      log.stop();
    });

    it('asks the pages that hold what a mutation removes from the feed, whatever stableUnder says', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      // As the compiler writes `remove: { from: feed, value: todo }`: the server took it out of the feed.
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true }, { remove: { from: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' }, value: { __typename: 'Todo', id: 't3' } } });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1).length).toBeGreaterThan(0));
      await sleep(80);
      expect(pages(log).find((entry) => (entry.variables as { after: string | null }).after === 't2')?.cause?.rule).toBe('Todo removed');
      log.stop();
    });

    it('changes nothing with Graphcache', async () => {
      const { server, log } = await loaded(graphcache(), { ruled: true, stableUnder: ['done'] });
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:o t5:o'));
      await sleep(80);
      expect(after(server, 'Feed_feedPagesQuery', 1)).toEqual([]);
      expect(log.find((entry) => entry.kind === 'mutation')!.skipped).toBeUndefined();
      log.stop();
    });
  });

  describe("a query's list under the refetch rule, with the stableUnder its definition declares", () => {
    const loaded = async (exchange: typeof cacheExchange, artifact: OperationArtifact) => {
      const server = createServer();
      const client = start(server.client(exchange), h(List, { key: 'list', artifact }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(`list ${ALL}`));
      // Preact runs a mount's effects after the next frame: the views register then.
      await painted();
      return { server, client, log: requestLog(client) };
    };
    const asked = (log: ReturnType<typeof requestLog>) => log.filter((entry) => entry.operation === 'ListQuery' && entry.kind !== 'mutation').map((entry) => entry.cause?.rule);
    const skipped = (log: ReturnType<typeof requestLog>) => (log.find((entry) => entry.kind === 'mutation')!.skipped ?? []).filter((entry) => entry.operation === 'ListQuery').map((entry) => entry.rule);
    const refetch = (target: unknown) => (bindings as unknown as { refetch(target: unknown): Promise<void> }).refetch(target);

    it('leaves the query alone when the result changes only a field its stableUnder names, of an item its list holds', async () => {
      const { server, log } = await loaded(cacheExchange, listStable);
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('list t1:o t2:o t3:x t4:o t5:o'));
      await sleep(80);
      expect(after(server, 'ListQuery', 1)).toEqual([]);
      expect(skipped(log)).toEqual(['patched']);
      log.stop();
    });

    it('asks the query without stableUnder, as any list', async () => {
      const { server, log } = await loaded(cacheExchange, listRuled);
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'ListQuery', 1)).toHaveLength(1));
      expect(asked(log)).toEqual(['list of Todo']);
      log.stop();
    });

    it('asks the query when the result changes a field not in stableUnder, or has an item its list does not hold, in the words a feed has', async () => {
      const { server, log } = await loaded(cacheExchange, listStable);
      await seen.mutate(rename, 'rename', { id: 't3', text: 'renamed' });
      await until(() => expect(after(server, 'ListQuery', 1)).toHaveLength(1));
      expect(asked(log)).toEqual(['list of Todo (Todo.text is not in stableUnder)']);
      await sleep(80);
      log.clear();
      await seen.mutate(addTodo, 'addTodo', { text: 'new' });
      await until(() => expect(after(server, 'ListQuery', 2)).toHaveLength(1));
      expect(asked(log)).toEqual(['list of Todo (Todo t6 is not in the list)']);
      log.stop();
    });

    it('never takes a field its list is asked by as stable: the server filters by it', async () => {
      const { server, log } = await loaded(cacheExchange, listByDone);
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'ListQuery', 1)).toHaveLength(1));
      expect(asked(log)).toEqual(['list of Todo (the list is filtered by done)']);
      log.stop();
    });

    it('says in development which field changed the list when its next answer has other items: a wrong declaration is findable', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { server, log } = await loaded(cacheExchange, listStable);
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('list t1:o t2:o t3:x t4:o t5:o'));
      await sleep(80);
      expect(after(server, 'ListQuery', 1)).toEqual([]);
      // The server's list leaves done todos out: what stableUnder said it does not do.
      const all = server.todos;
      server.todos = all.filter((todo) => !todo.done);
      await refetch(seen.list);
      await until(() => expect(text()).toBe('list t1:o t2:o t4:o t5:o'));
      const said = warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes('stableUnder'));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain('ListQuery declares stableUnder naming Todo.done, and was left alone after SetDoneResult changed it');
      expect(said[0]).toContain('([t1, t2, t3, t4, t5] then, [t1, t2, t4, t5] now)');
      expect(said[0]).toContain('its filter or order depends on done. Take it out of stableUnder.');
      // Said once: the answer after it is not checked again.
      server.todos = all;
      await refetch(seen.list);
      await until(() => expect(text()).toBe('list t1:o t2:o t3:x t4:o t5:o'));
      expect(warn.mock.calls.filter((call) => String(call[0]).includes('stableUnder'))).toHaveLength(1);
      log.stop();
    });

    it('says nothing when the next answer holds the same items in the same order', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { server, log } = await loaded(cacheExchange, listStable);
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('list t1:o t2:o t3:x t4:o t5:o'));
      await refetch(seen.list);
      await until(() => expect(after(server, 'ListQuery', 1)).toHaveLength(1));
      await sleep(40);
      expect(warn.mock.calls.filter((call) => String(call[0]).includes('stableUnder'))).toEqual([]);
      log.stop();
    });

    it('changes nothing with Graphcache', async () => {
      const { server, log } = await loaded(graphcache(), listStable);
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('list t1:o t2:o t3:x t4:o t5:o'));
      await sleep(80);
      expect(after(server, 'ListQuery', 1)).toEqual([]);
      expect(log.find((entry) => entry.kind === 'mutation')!.skipped).toBeUndefined();
      log.stop();
    });
  });
}
