/**
 * On one cache: mutations pending over each other (a remove over an insert, a patch of an inserted
 * object, an insert a later mutation removes), inserts into a list or feed while pages are to load, and
 * into the list read with the call's argument values only. Run by `suite.ts`, once for each cache.
 */
import { expect } from 'vitest';
import { temporaryId, type OperationArtifact } from '../../src/index.ts';
import { createServer, gate, query, show, sleep } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import { addTodo, deleteTodo, setDoneOptimistic, type Todo } from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function pendingMutations(
  suite: CacheSuite,
  label: CacheSuite['caches'][number][0],
  exchange: CacheSuite['caches'][number][1],
): void {
  const { view, h, it, startQuery, app, seen, Todos, Feed, Mutator, start, text, plain, after, ALL } = suite;
  it(`a pending remove still hides an insert once it is confirmed (${label})`, async () => {
    const server = createServer();
    const addReply = gate(),
      removeReply = gate(),
      listReply = gate();
    server.hold = ({ operation, after }) => {
      if (operation === 'AddMutation') return addReply.promise;
      if (operation === 'DeleteMutation') return removeReply.promise;
      if (operation === 'TodosQuery' && after) return listReply.promise;
    };
    server.fail = ({ operation }) => operation === 'DeleteMutation';
    view.render(
      h(
        view.StrictMode,
        null,
        app(server.client(exchange()), [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]),
      ),
    );
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: [],
      },
    );
    let removed: Promise<unknown> | undefined;
    try {
      await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
      removed = seen
        .mutate(deleteTodo, 'deleteTodo', { id }, { remove: { __typename: 'Todo', id }, refetch: false })
        .catch((error) => error);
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
    const addReply = gate(),
      patchReply = gate(),
      listReply = gate();
    server.hold = ({ operation, after }) => {
      if (operation === 'AddMutation') return addReply.promise;
      if (operation === 'SetDoneOptimistic') return patchReply.promise;
      if (operation === 'TodosQuery' && after) return listReply.promise;
    };
    server.fail = ({ operation }) => operation === 'SetDoneOptimistic';
    view.render(
      h(
        view.StrictMode,
        null,
        app(server.client(exchange()), [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]),
      ),
    );
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
        refetch: [],
      },
    );
    let patched: Promise<unknown> | undefined;
    try {
      await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
      patched = seen
        .mutate(setDoneOptimistic, 'setDone', { id, done: true }, { optimistic: { id, done: true }, refetch: false })
        .catch((error) => error);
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
    const add = gate(),
      del = gate();
    server.hold = ({ operation }) =>
      operation === 'AddMutation' ? add.promise : operation === 'DeleteMutation' ? del.promise : undefined;
    server.fail = ({ operation }) => operation === 'DeleteMutation';
    start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    const id = temporaryId();
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: { into: { parent: null, key: 'todos', type: 'Todo' }, value: { __typename: 'Todo', id, done: false } },
      },
    );
    let deleted: Promise<unknown> | undefined;
    try {
      await until(() => expect(text()).toBe(`${id}:o ${ALL}`));
      deleted = seen
        .mutate(deleteTodo, 'deleteTodo', { id }, { remove: { __typename: 'Todo', id } })
        .catch((error) => error);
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
      await until(() =>
        expect(
          server.requests
            .filter((request) => request.operation === 'DeleteMutation')
            .map((request) => request.variables),
        ).toEqual([{ id: 't6' }]),
      );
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
      const client = start(
        server.client(exchange()),
        feed ? h(Feed, { key: 'feed' }) : h(Todos, { key: 'todos' }),
        h(Mutator, { key: 'mutator' }),
      );
      const shown = (rows: string) => (feed ? `feed ${rows}` : rows);
      if (feed) {
        await until(() => expect(text()).toBe('feed t1:o t2:o'));
        void seen.feed!.loadMore();
        await until(() => expect(text()).toBe(shown('t1:o t2:o t3:o t4:o')));
      } else await until(() => expect(text()).toBe(ALL));
      const before = feed ? 't1:o t2:o t3:o t4:o' : ALL;
      // The key the server gives it, known when the call is made.
      const value = { __typename: 'Todo', id: 't6', done: false };
      const added = seen.mutate(
        addTodo,
        'addTodo',
        { text: 'new' },
        {
          insert: {
            into: feed
              ? { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' }
              : { parent: null, key: 'todos', type: 'Todo' },
            value,
          },
        },
      );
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
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      {
        insert: {
          into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' },
          value: { __typename: 'Todo', id, done: false },
          at: 'end',
        },
        refetch: false,
      },
    );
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
    const filtered = query(
      'Filtered',
      'query Filtered($limit: Int) { todos_filter: todos(limit: $limit) { __typename id done } }',
    );
    function Filtered({ limit }: { limit: number }) {
      const data = startQuery(filtered, { limit }) as unknown as { todos_filter: Todo[] };
      return h('p', null, `[${show(data.todos_filter)}]`);
    }
    start(
      server.client(exchange()),
      h(Filtered, { key: 'one', limit: 1 }),
      h(Filtered, { key: 'two', limit: 2 }),
      h(Mutator, { key: 'mutator' }),
    );
    await until(() => expect(text()).toBe('[t1:o][t1:o t2:o]'));
    const id = temporaryId();
    // What the compiler makes of `insert: { into: query.todos({ limit }) }` with limit 2.
    const into = { parent: null, key: 'todos_filter', type: 'Todo', args: { limit: 2 }, paths: ['limit', 'limit'] };
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      { insert: { into, value: { __typename: 'Todo', id, done: false } }, refetch: false },
    );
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
    const first = query(
      'FirstFragmented',
      'query FirstFragmented($limit_a: Int) { ...List_a } fragment List_a on Query { todos_list: todos(limit: $limit_a) { __typename id done } }',
    );
    const second = query(
      'SecondFragmented',
      'query SecondFragmented($limit_b: Int) { ...List_b } fragment List_b on Query { todos_list: todos(limit: $limit_b) { __typename id done } }',
    );
    function Fragmented({ artifact, variables }: { artifact: OperationArtifact; variables: object }) {
      const data = startQuery(artifact, variables) as unknown as { todos_list: Todo[] };
      return h('p', null, `[${show(data.todos_list)}]`);
    }
    start(
      server.client(exchange()),
      h(Fragmented, { key: 'one', artifact: first, variables: { limit_a: 1 } }),
      h(Fragmented, { key: 'two', artifact: second, variables: { limit_b: 2 } }),
      h(Mutator, { key: 'mutator' }),
    );
    await until(() => expect(text()).toBe('[t1:o][t1:o t2:o]'));
    const id = temporaryId();
    // What the compiler makes of `insert: { into: query.todos({ limit }) }` with limit 2, where a fragment reads the list.
    const into = { parent: null, key: 'todos_list', type: 'Todo', args: { limit: 2 }, fields: ['limit'] };
    const added = seen.mutate(
      addTodo,
      'addTodo',
      { text: 'new' },
      { insert: { into, value: { __typename: 'Todo', id, done: false } }, refetch: false },
    );
    try {
      await until(() => expect(text()).toContain(id));
      expect(text()).toBe(`[t1:o][${id}:o t1:o t2:o]`);
    } finally {
      hold.release();
      await added;
    }
  });
}
