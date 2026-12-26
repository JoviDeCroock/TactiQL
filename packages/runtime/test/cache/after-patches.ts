/**
 * On one cache: what is asked after a patch (a cache-only query, a preload, data server rendering
 * restored, answers counted by request) and what a patch writes (an event over a late reply, a nested
 * object's typename, an inserted object shown once, a field read with arguments, `mock()` values, a
 * payload wrapper's null). Run by `suite.ts`, once for each cache.
 */
import { mapExchange, ssrExchange } from '@urql/core';
import { expect } from 'vitest';
import { connect } from '../../src/client.ts';
import { temporaryId, toDocument } from '../../src/index.ts';
import { mock } from '../../src/testing.ts';
import { createServer, gate, query, show, sleep } from '../optimistic.ts';
import { quiet, until } from '../scenarios.ts';
import {
  addTodo,
  archive,
  authorsQuery,
  deleteTodo,
  events,
  firstQuery,
  type Mutate,
  saveTodo,
  setDone,
  setDoneOptimistic,
  todosQuery,
} from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function afterPatches(
  suite: CacheSuite,
  label: CacheSuite['caches'][number][0],
  exchange: CacheSuite['caches'][number][1],
): void {
  const {
    view,
    h,
    bindings,
    it,
    startQuery,
    startMutation,
    app,
    seen,
    Todos,
    First,
    Feed,
    Mutator,
    Events,
    start,
    text,
    plain,
    after,
    ALL,
  } = suite;
  it(`does not ask the network for a stale query whose request policy is cache-only (${label})`, async () => {
    const server = createServer();
    server.requestPolicy = 'cache-only';
    const client = server.client(exchange());
    await client.query(toDocument(firstQuery), { limit: suite.run + 3 }, { requestPolicy: 'network-only' }).toPromise();
    start(client, h(First, { key: 'first' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('first t1:o t2:o'));
    view.render(app(client, [h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe(''));
    await seen.mutate(
      archive,
      'archive',
      { id: 't1' },
      { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
    );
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
    const preload = connect(client).preload({
      artifact: firstQuery,
      arity: 0,
      variables: () => [{ limit: suite.run + 2 }, undefined],
      read: (data: unknown) => data,
    });
    try {
      await until(() => expect(server.requests.some(({ operation }) => operation === 'FirstQuery')).toBe(true));
      await seen.mutate(
        archive,
        'archive',
        { id: 't1' },
        { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
      );
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    } finally {
      hold.release();
      await preload;
    }
    view.render(app(client, [h(Todos, { key: 'todos' }), h(First, { key: 'first' })]));
    await until(() => expect(text()).toContain('first t1:x t2:o'));
    await until(() =>
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([
        0, 1,
      ]),
    );
    await quiet();
    expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([
      0, 1,
    ]);
  });

  // urql sends a request for a key that has one in flight once the cache handed out a result
  // for it, as Graphcache does when a mutation's result changes the key's data. The document
  // cache gives each answer the operation that asked for it.
  it.skipIf(label === 'document cache')(
    `counts an answer as new as the request it answers when two requests for a query overlap a patch (${label})`,
    async () => {
      const server = createServer();
      const older = gate(),
        newer = gate();
      const held: number[] = [];
      let holding = false;
      server.hold = ({ operation }, number) => {
        if (operation !== 'TodosQuery' || held.length >= 2 || !holding) return undefined;
        held.push(number);
        return held.length === 1 ? older.promise : newer.promise;
      };
      // The newer request fails: only the older one's answer, from before the patch, is shown.
      server.fail = ({ operation }) =>
        operation === 'TodosQuery' && held.length === 2 && server.requests.length === held[1];
      // The network's answers of the query, as they come back to the cache.
      let answered = 0;
      const client = server.client(
        exchange(),
        mapExchange({ onResult: (result) => void (result.operation.kind === 'query' && answered++) }),
      );
      start(client, h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe(ALL));
      // A first patch: from here on requests carry when they went out.
      await seen.mutate(setDone, 'setDone', { id: 't5', done: false }, { refetch: false });
      const limit = suite.run;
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
      await until(() =>
        expect(server.requests.filter(({ operation }) => operation === 'TodosQuery')).toHaveLength(before + 1),
      );
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    },
  );

  it(`keeps an event that came after the server ran a mutation over that mutation's late reply (${label})`, async () => {
    const server = createServer();
    const hold = gate();
    const transport = events();
    server.hold = ({ operation }) => (operation === 'SetDoneOptimistic' ? hold.promise : undefined);
    const client = server.client(exchange(), transport.exchange);
    start(client, h(Todos, { key: 'todos' }), h(Events, { key: 'events' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(`${ALL}event -`));
    await until(() => expect(transport.sinks).toHaveLength(1));
    const mutation = seen.mutate(
      setDoneOptimistic,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true }, refetch: false },
    );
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
    const { useAction } = bindings as unknown as {
      useAction(fn: () => Promise<unknown>): [() => Promise<unknown>, boolean, Error | undefined];
    };
    function Action() {
      const mutate = startMutation();
      const [action, pending, error] = useAction(() =>
        mutate(deleteTodo, 'deleteTodo', { id: 't2' }, { remove: { __typename: 'Todo', id: 't2' }, refetch: false }),
      );
      runAction = action;
      return h('p', null, pending ? 'pending' : error ? 'error' : 'idle');
    }
    const client = start(
      server.client(exchange()),
      h(Todos, { key: 'todos' }),
      h(Feed, { key: 'feed' }),
      h(Action, { key: 'action' }),
    );
    await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:oidle`));
    const finished = runAction();
    try {
      await until(() => expect(text()).toBe('t1:o t3:o t4:o t5:ofeed t1:opending'));
      // A feed's pages stay as they are: the next page starts where the server's did.
      expect(seen.feed!.pages).toHaveLength(1);
      expect(seen.feed!.hasMore).toBe(true);
    } finally {
      hold.release();
    }
    expect(await finished).toBeUndefined();
    await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:oerror`));
    expect(plain(client)).toBe(true);
  });

  it(`asks the network once for data server rendering restored from before a patch (${label})`, async () => {
    const server = createServer();
    const rendering = ssrExchange({ isClient: false });
    await server
      .client(exchange(), rendering)
      .query(toDocument(firstQuery), { limit: suite.run + 3 })
      .toPromise();
    const restored = ssrExchange({ isClient: true, initialState: rendering.extractData() });
    const client = server.client(exchange(), restored);
    await (connect(client).mutation as unknown as Mutate)(
      archive,
      'archive',
      { id: 't1' },
      { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
    );
    start(client, h(First, { key: 'first' }));
    await until(() => expect(text()).toBe('first t1:x t2:o'));
    await until(() =>
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([
        0, 1,
      ]),
    );
    await quiet();
    expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([
      0, 1,
    ]);
  });

  it(`gives a nested object of an inserted value the typename the compiler writes in it (${label})`, async () => {
    const server = createServer();
    for (const todo of server.todos) todo.author = { id: 'u1', name: 'Ada' };
    const hold = gate();
    server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
    function Typenames() {
      const data = startQuery(authorsQuery, { limit: suite.run }) as unknown as {
        todos: { id: string; author: { __typename: string; name: string } }[];
      };
      return h('p', null, data.todos.map(({ id, author }) => `${id}:${author.__typename}:${author.name}`).join(' '));
    }
    start(server.client(exchange()), h(Typenames, { key: 'names' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:User:Ada'));
    const id = temporaryId();
    // `value: { id, done: false, author: { id: 'u2', name: 'Bea' } }`, compiled.
    const value = { __typename: 'Todo', id, done: false, author: { __typename: 'User', id: 'u2', name: 'Bea' } };
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      { insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value } },
    );
    try {
      await until(() => expect(text()).toContain(`${id}:User:Bea`));
    } finally {
      hold.release();
      await added;
    }
  });

  it(`shows the inserted object once, as the server returned it, when a refetch brought it in while the insert ran (${label})`, async () => {
    const server = createServer();
    const hold = gate(),
      refreshed = gate();
    server.hold = ({ operation, after }) =>
      operation === 'AddMutation' ? hold.promise : operation === 'TodosQuery' && after ? refreshed.promise : undefined;
    let target: unknown;
    function List() {
      const data = startQuery(todosQuery, { limit: suite.run });
      target = data;
      return h('p', null, show(data.todos));
    }
    start(server.client(exchange()), h(List, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: false,
      },
    );
    try {
      await until(() => expect(server.todos[0]!.id).toBe('t6'));
      await bindings.refetch(target);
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
    const withNotes = query(
      'WithNotes',
      'query WithNotes($limit: Int) { todos(limit: $limit) { __typename id done en: note(locale: "en") fr: note(locale: "fr") } }',
    );
    function Notes() {
      const data = startQuery(withNotes, { limit: suite.run }) as unknown as {
        todos: { id: string; done: boolean; en: string; fr: string }[];
      };
      return h('p', null, data.todos[0] && JSON.stringify(data.todos[0]));
    }
    const shows = (done: boolean, note: boolean) =>
      expect(text()).toBe(JSON.stringify({ __typename: 'Todo', id: 't1', done, en: `en:${note}`, fr: `fr:${note}` }));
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
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: {
          into: { parent: null, key: 'todos', type: 'Todo' },
          value: mock({ __typename: 'Todo', id, done: false }),
        },
      },
    );
    try {
      await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
    } finally {
      hold.release();
      await added;
    }
  });

  it(`takes back a payload wrapper's patch when its result is null, keeping an overlapping edit (${label})`, async () => {
    const server = createServer();
    const first = gate(),
      second = gate();
    server.hold = ({ operation }) =>
      operation === 'SaveMutation' ? first.promise : operation === 'SetDoneOptimistic' ? second.promise : undefined;
    const client = server.client(exchange());
    start(
      client,
      h(Todos, { key: 'todos' }),
      h(First, { key: 'first' }),
      h(Feed, { key: 'feed' }),
      h(Mutator, { key: 'mutator' }),
    );
    await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
    server.locked.add('t1');
    const saved = seen.mutate(
      saveTodo,
      'saveTodo',
      { id: 't1', done: true, other: 'none' },
      { optimistic: { todo: { id: 't1', done: true } } },
    );
    server.arrive = ({ operation }) => (operation === 'SetDoneOptimistic' ? second.promise : undefined);
    const edited = (connect(client).mutation as unknown as Mutate)(
      setDoneOptimistic,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true } },
    );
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
}
