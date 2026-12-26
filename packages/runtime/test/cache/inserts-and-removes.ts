/**
 * `remove` and `insert` of a mutation: a removed object hidden in every list until data from after the
 * mutation, an inserted one shown in its list and then the server's in its place, `refetch: false`,
 * a feed's connection, and values the list selects differently. Run by `suite.ts`.
 */
import { expect, vi } from 'vitest';
import { temporaryId } from '../../src/index.ts';
import { createServer, gate, sleep } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import { addTodo, artifact, deleteTodo, setDone } from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function insertsAndRemoves(suite: CacheSuite): void {
  const { h, it, seen, Todos, Feed, Bounded, Authors, Mutator, start, text, plain, after, ALL } = suite;
  it('hides a removed object from every list while the mutation runs, and shows it again when it fails', async () => {
    const server = createServer();
    const held = gate();
    server.hold = (request) => (request.operation === 'DeleteMutation' ? held.promise : undefined);
    server.fail = (request) => request.operation === 'DeleteMutation';
    const client = start(
      server.client(),
      h(Todos, { key: 'todos' }),
      h(Feed, { key: 'feed' }),
      h(Mutator, { key: 'mutator' }),
    );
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
    expect(
      seen.texts.every((shown, index) => index < seen.texts.indexOf('t1:o t2:o t4:o t5:o') || !shown.includes('t3')),
    ).toBe(true);
    expect(text()).toBe('t1:o t2:o t4:o t5:o');
  });

  it('removes with one request only when refetch is false, and keeps the object hidden', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await seen.mutate(
      deleteTodo,
      'deleteTodo',
      { id: 't5' },
      { remove: { __typename: 'Todo', id: 't5' }, refetch: false },
    );
    await sleep(60);
    expect(server.requests.filter((request) => request.after >= 1)).toEqual([]);
    expect(text()).toBe('t1:o t2:o t3:o t4:o');
  });

  it('shows an inserted object in its list, then the object the server returned in its place until the list is refetched, never twice', async () => {
    const server = createServer();
    server.delay = (request) => (request.after > 0 && request.operation === 'TodosQuery' ? 60 : 5);
    // The answer waits until the list showed the value.
    const hold = gate();
    server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const done = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: [],
      },
    );
    await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
    hold.release();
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
  it("with refetch: false an insert asks nothing: the object the server returned takes the value's place until the list is next asked", async () => {
    const server = createServer();
    const hold = gate();
    server.hold = ({ operation }) => (operation === 'AddMutation' ? hold.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const id = temporaryId();
      const done = seen.mutate(
        addTodo,
        'addTodo',
        { text: 'new' },
        {
          insert: {
            into: { parent: null, key: 'todos', type: 'Todo' },
            value: { __typename: 'Todo', id, done: false },
          },
          refetch: false,
        },
      );
      await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
      hold.release();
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

  it("with refetch: false, the list's next answer that has the object elsewhere than insert.at says so in development, and shows the server's list", async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await seen.mutate(
        addTodo,
        'addTodo',
        { text: 'new' },
        {
          insert: {
            into: { parent: null, key: 'todos', type: 'Todo' },
            value: { __typename: 'Todo', id: temporaryId(), done: false },
            at: 'end',
          },
          refetch: false,
        },
      );
      await until(() => expect(text()).toBe(`${ALL} t6:o`));
      await seen.mutate(setDone, 'setDone', { id: 't2', done: true });
      await until(() => expect(plain(client)).toBe(true), 1000);
      expect(text()).toBe('t6:o t1:o t2:x t3:o t4:o t5:o');
      expect(warn.mock.calls.flat().join('\n')).toMatch(
        /AddMutation inserted Todo:.*t6.* at the end .* with refetch: false, and the server's list has it at 0 of 6/,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('with refetch: false, an end insert into a list bounded by first that shows all of it is asked: the row would be past its end', async () => {
    const server = createServer();
    // start() moves run on: the limit the screen reads, the insert's too.
    const limit = suite.run + 1;
    start(server.client(), h(Bounded, { key: 'todos', limit }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    await seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: {
          into: { parent: null, key: 'todos', type: 'Todo', args: { first: 5, limit } },
          value: { __typename: 'Todo', id: temporaryId(), done: false },
          at: 'end',
        },
        refetch: false,
      },
    );
    await until(() => expect(after(server, 'BoundedQuery', 1)).toHaveLength(1));
    await until(() => expect(text()).toBe(`t6:o ${ALL}`));
  });

  it("with refetch: false, a result without an object of the list's type to take the value's place: the list is asked", async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    await seen.mutate(
      deleteTodo,
      'deleteTodo',
      { id: 't5' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: false,
      },
    );
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe('t1:o t2:o t3:o t4:o');
  });

  // The compiler selects on the result every field the value writes; a field the result still lacks (one with
  // arguments, a hand-written artifact) would keep the value's: the list is asked, as for a result with no object.
  it("with refetch: false, a result whose object lacks a field the value writes: the list is asked, and shows the server's", async () => {
    const server = createServer();
    const keyOnly = artifact(
      'AddKeyOnly',
      'mutation AddKeyOnly($text: String!) { addTodo(text: $text) { __typename id } }',
      { typenames: ['Todo'], entities: { Todo: { keys: ['id'], fields: [] } } },
    );
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    await seen.mutate(
      keyOnly,
      'addTodo',
      { text: 'new' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: true } },
        refetch: false,
      },
    );
    await until(() => expect(after(server, 'TodosQuery', 1)).toHaveLength(1));
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(text()).toBe(`t6:o ${ALL}`);
  });

  it('a result that carries every field an end insert into a feed writes takes its place, asking nothing with refetch: false; one that lacks a field asks the feed', async () => {
    const server = createServer();
    const keyOnly = artifact(
      'AddKeyOnly',
      'mutation AddKeyOnly($text: String!) { addTodo(text: $text) { __typename id } }',
      { typenames: ['Todo'], entities: { Todo: { keys: ['id'], fields: [] } } },
    );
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
    await seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      { insert: { into, value: { __typename: 'Todo', id: temporaryId(), done: true }, at: 'end' }, refetch: false },
    );
    await until(() => expect(text()).toBe(`feed ${ALL} t6:o`));
    await sleep(60);
    expect(pages()).toEqual([]);
    // Its result has no done: the row would keep the value's, so the feed is asked.
    await seen.mutate(
      keyOnly,
      'addTodo',
      { text: 'newer' },
      { insert: { into, value: { __typename: 'Todo', id: temporaryId(), done: true }, at: 'end' }, refetch: false },
    );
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
    const done = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: {
          into: { parent: null, key: 'todos', type: 'Todo' },
          value: { __typename: 'Todo', id, done: false },
          at: 'end',
        },
      },
    );
    // oxlint-disable-next-line vitest/valid-expect -- awaited once the server may fail.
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
    const atStart = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'a' },
      { insert: { into: feed, value: { __typename: 'Todo', id: first, done: false } } },
    );
    const atEnd = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'b' },
      { insert: { into: feed, value: { __typename: 'Todo', id: last, done: false }, at: 'end' } },
    );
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
    const done = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: {
          into: { parent: null, key: 'todos', type: 'Todo' },
          value: { __typename: 'Todo', id: temporaryId() },
        },
      },
    );
    await expect(done).rejects.toThrow();
    expect(seen.texts.every((shown) => !shown.includes('temporary'))).toBe(true);
    expect(warn.mock.calls.flat().join('\n')).toMatch(
      /the list's items select "done", which insert.value does not have/,
    );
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
    const done = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: {
          into: { parent: null, key: 'todos', type: 'Todo' },
          value: { __typename: 'Todo', id, done: false, author: viewer },
        },
      },
    );
    await until(() => expect(text()).toBe(`${id}:Ada t1:Ada t2:Ada t3:Ada t4:Ada t5:Ada`));
    held.release();
    await done;
    await until(() => expect(plain(client)).toBe(true), 1000);
    expect(warn).not.toHaveBeenCalled();
  });
}
