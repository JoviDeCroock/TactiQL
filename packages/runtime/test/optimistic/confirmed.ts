/**
 * What stays once a mutation is confirmed: the newest value when an older request or refetch answers
 * after it, overlays let go when no query shows them, a nested object written over null, the pages a
 * failed mutation leaves, and object identities. Run by `suite.ts`.
 */
import type { Client } from '@urql/core';
import { expect, it } from 'vitest';
import { toDocument, unguarded, type OperationArtifact, type Pages } from '../../src/index.ts';
import {
  type Connection,
  createServer,
  feedQuery,
  gate,
  mutation,
  query,
  setDoneMutation,
  show,
  sleep,
  type Todo,
  todoQuery,
  todosQuery,
} from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

/**
 * With no overlay left, query operations are not stamped any more. The client's entry
 * points stay wrapped after its first mutation: query operations carry when they went to
 * the network, for the staleness rule; they still call the client's own.
 */
async function expectUnstamped(
  client: Client,
  execute: Client['executeRequestOperation'],
  reexecute: Client['reexecuteOperation'],
) {
  expect(client.executeRequestOperation).not.toBe(execute);
  expect(client.reexecuteOperation).not.toBe(reexecute);
  const result = await client.query(toDocument(todoQuery), { id: 't1' }, { requestPolicy: 'network-only' }).toPromise();
  expect(result.operation.context.tactiqlStamp).toBeUndefined();
  expect(result.operation.context.tactiqlSent).toMatchObject({ at: expect.any(Number) });
}

export function confirmedValues(suite: OptimisticSuite): void {
  const {
    view,
    h,
    startQuery,
    startPages,
    refetch,
    app,
    seen,
    Todos,
    Mutator,
    start,
    text,
    toggle,
    plain,
    todosAfter,
  } = suite;
  it('lets the event loop run when a refetch caused by an earlier mutation answers during a later one', async () => {
    const server = createServer();
    const refetched = gate();
    const second = gate();
    server.hold = ({ operation, variables, after }) =>
      operation === 'TodosQuery' && after === 1
        ? refetched.promise
        : operation === 'SetDoneMutation' && variables.done === true
          ? second.promise
          : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    // The server answers false: the screen already agrees, so the overlay goes at once.
    await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(plain(client)).toBe(true));
    await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
    // The cache's refetch is still out, sent while no overlay existed, when the next mutation starts.
    const done = seen.mutate(
      setDoneMutation,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true } },
    );
    await until(() =>
      expect(server.requests.filter(({ operation }) => operation === 'SetDoneMutation')).toHaveLength(2),
    );
    refetched.release();
    await until(() => expect(text()).toContain('t1:x'));
    await sleep(50);
    expect(text()).toContain('t1:x');
    second.release();
    await done;
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toContain('t1:x');
  });

  it('keeps the newest confirmed value when a refetch sent before the mutation fails, and lets the client go', async () => {
    const server = createServer();
    const older = gate();
    let failing = false;
    server.fail = ({ operation }) => failing && operation === 'TodosQuery';
    server.hold = ({ operation, after }) =>
      failing && operation === 'TodosQuery' && after === 0 ? older.promise : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    const execute = client.executeRequestOperation;
    const reexecute = client.reexecuteOperation;
    await until(() => expect(text()).toContain('t1:o'));
    const requests = server.requests.length;
    failing = true;
    const refreshed = refetch(seen.query).catch((error: Error) => error);
    await until(() => expect(server.requests).toHaveLength(requests + 1));
    await toggle('t1', true);
    failing = false;
    older.release();
    expect(await refreshed).toBeInstanceOf(Error);
    await until(() => expect(text()).toContain('t1:x'));
    await until(() => expect(todosAfter(server, 1)).toHaveLength(1), 250);
    await until(() => expect(plain(client)).toBe(true), 250);
    await expectUnstamped(client, execute, reexecute);
  });

  // Right after the first render Preact's hook is not subscribed yet (it subscribes after
  // paint): the answers to the refetch and to the request the overlay asks for reach no
  // view, and the overlay still has to learn of them.
  it('keeps a confirmed value that the screen agrees with when an older request answers after it', async () => {
    const server = createServer();
    const older = gate();
    let holding = false;
    server.hold = ({ operation }) => (holding && operation === 'TodosQuery' ? older.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const requests = server.requests.length;
    // A refetch reads `done: true` on the server and is held; the mutation then sets it back.
    server.todos[0]!.done = true;
    holding = true;
    const refetched = refetch(seen.query);
    await until(() => expect(server.requests).toHaveLength(requests + 1));
    try {
      await seen.mutate(
        setDoneMutation,
        'setDone',
        { id: 't1', done: false },
        { optimistic: { id: 't1', done: false } },
      );
      expect(server.todos[0]!.done).toBe(false);
      expect(text()).toContain('t1:o');
      seen.texts = [];
      holding = false;
      older.release();
      await refetched;
      await sleep(70);
      expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
      await until(() => expect(plain(client)).toBe(true));
    } finally {
      older.release();
      await refetched;
    }
  });

  it('lets a confirmed overlay go when the last query that showed it changes variables', async () => {
    const server = createServer();
    const old = gate();
    let oldLimit: number | undefined;
    server.hold = ({ operation, variables, after }) =>
      operation === 'TodosQuery' && variables.limit === oldLimit && after >= 1 ? old.promise : undefined;
    const client = server.client();
    const execute = client.executeRequestOperation;
    const reexecute = client.reexecuteOperation;
    start(client, h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    oldLimit = suite.run;
    await client.query(toDocument(todosQuery), { limit: suite.run + 1 }).toPromise();
    await toggle('t1', true);
    await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
    try {
      suite.run++;
      view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
      await until(() => expect(server.requests.some(({ variables }) => variables.limit === suite.run)).toBe(true));
      await until(() => expect(text()).toContain('t1:x'));
      await until(() => expect(plain(client)).toBe(true), 500);
      await expectUnstamped(client, execute, reexecute);
    } finally {
      old.release();
    }
  });

  it('keeps an older pending edit covered by a newer confirmed one, after the refetch too', async () => {
    const server = createServer();
    const first = gate();
    server.hold = ({ operation, variables }) =>
      operation === 'SetDoneMutation' && variables.done ? first.promise : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const older = seen.mutate(
      setDoneMutation,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true } },
    );
    try {
      await until(() => expect(text()).toContain('t1:x'));
      seen.texts = [];
      await seen.mutate(
        setDoneMutation,
        'setDone',
        { id: 't1', done: false },
        { optimistic: { id: 't1', done: false } },
      );
      await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
      await sleep(30);
      expect(server.todos[0]!.done).toBe(false);
      expect(text()).toContain('t1:o');
      expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
    } finally {
      first.release();
      await older;
    }
    // The older mutation then succeeds, answering true although the server ran it first:
    // the server's value, from a refetch after it settled, is what stays.
    expect(seen.texts.filter((shown) => shown.includes('t1:x'))).toEqual([]);
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toContain('t1:o');
    expect(todosAfter(server, 2).length).toBeGreaterThan(0);
  });

  it('shows a nested object written over null when it has every key the query selects there, and keeps null otherwise', async () => {
    const server = createServer();
    const answer = gate();
    server.hold = ({ operation }) => (operation === 'AssignMutation' ? answer.promise : undefined);
    // What the compiler tells the runtime about a query's nullable objects: the keys it selects there.
    const detail: OperationArtifact = {
      ...query('AuthorQuery', 'query AuthorQuery { todo(id: "t1") { __typename id author { __typename id name } } }'),
      nullable: { 'todo.author': { __typename: 0, id: 0, name: 0 } },
    };
    const more: OperationArtifact = {
      ...query(
        'HandleQuery',
        'query HandleQuery { todo(id: "t1") { __typename id author { __typename id name handle: name } } }',
      ),
      nullable: { 'todo.author': { __typename: 0, id: 0, name: 0, handle: 0 } },
    };
    const assign: OperationArtifact = {
      ...mutation(
        'AssignMutation',
        'mutation AssignMutation($id: ID!, $author: ID) { assign(id: $id, author: $author) { __typename id author { __typename id name } } }',
      ),
      optimistic: { keys: { Todo: ['id'] }, fields: { author: { keys: { User: ['id'] } } } },
    };
    function Author() {
      return h('p', null, startQuery(detail).todo!.author?.name ?? 'unassigned');
    }
    function Handle() {
      const author = startQuery(more).todo!.author as { handle: string } | null;
      return h('p', null, author ? ` @${author.handle}` : ' nobody');
    }
    start(server.client(), h(Author, { key: 'author' }), h(Handle, { key: 'handle' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('unassigned nobody'));
    const done = seen.mutate(
      assign,
      'assign',
      { id: 't1', author: 'u1' },
      { optimistic: { id: 't1', author: { id: 'u1', name: 'optimistic' } } },
    );
    try {
      // The second query selects a key the optimistic value does not have: it keeps its null.
      await until(() => expect(text()).toBe('optimistic nobody'), 200);
    } finally {
      answer.release();
      await done;
    }
    await until(() => expect(text()).toBe('confirmed @confirmed'));
  });

  it('keeps every loaded page when the mutation that changed what the next-page callback reads fails', async () => {
    const server = createServer();
    const answer = gate();
    server.hold = ({ operation }) => (operation === 'ToggleMutation' ? answer.promise : undefined);
    server.fail = ({ operation }) => operation === 'ToggleMutation';
    function Capped() {
      const feed = startPages<Connection>(
        feedQuery,
        (after = null) => [{ first: 2, after }, after],
        (data) => (data as { todoPages: Connection }).todoPages,
        (data) => {
          const page = data as Connection;
          return page.pageInfo.hasNextPage && !page.edges[0]?.node.done ? page.pageInfo.endCursor : undefined;
        },
      );
      seen.feed = feed as Pages<unknown>;
      const shown = show(feed.pages.flatMap(({ edges }) => edges.map(({ node }) => node)));
      seen.texts.push(shown);
      return h('p', null, shown);
    }
    start(server.client(), h(Capped, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    const done = toggle('t1', true).catch((error: Error) => error);
    // The overlay decorates the pages; which pages are loaded is the server's to say.
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o'));
    answer.release();
    expect(await done).toBeInstanceOf(Error);
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'), 300);
  });

  it('keeps object identities when the server confirms exactly the optimistic value', async () => {
    const server = createServer();
    const answer = gate();
    const refetched = gate();
    server.hold = ({ operation, after }) =>
      operation === 'ToggleMutation'
        ? answer.promise
        : operation === 'TodosQuery' && after > 0
          ? refetched.promise
          : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const done = toggle('t1', true);
    try {
      await until(() => expect(text()).toContain('t1:x'));
      const before = unguarded(seen.query as { todos: Todo[] });
      answer.release();
      await done;
      await until(() => expect(todosAfter(server, 1)).toHaveLength(1));
      await sleep(30);
      const after = unguarded(seen.query as { todos: Todo[] });
      expect(after.todos[0]).toBe(before.todos[0]);
      expect(after).toBe(before);
    } finally {
      answer.release();
      refetched.release();
      await done;
    }
    await until(() => expect(plain(client)).toBe(true));
  });

  it('shows an object that two fields of one query select, and leaves a field the query did not select alone', async () => {
    const server = createServer();
    const answer = gate();
    server.hold = ({ operation }) => (operation === 'SetDoneMutation' ? answer.promise : undefined);
    const twice = query(
      'TwiceQuery',
      'query TwiceQuery { left: todo(id: "t1") { __typename id done } right: todo(id: "t1") { __typename id done } minimal: todo(id: "t1") { __typename id text } }',
    );
    function Twice() {
      const data = startQuery(twice) as unknown as Record<'left' | 'right' | 'minimal', Todo>;
      expect(Object.keys(unguarded(data).minimal)).not.toContain('done');
      return h('p', null, [data.left.done, data.right.done, data.minimal.text].join('/'));
    }
    const client = start(server.client(), h(Twice, { key: 'twice' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('false/false/todo 1'));
    const done = seen.mutate(
      setDoneMutation,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true } },
    );
    try {
      await until(() => expect(text()).toBe('true/true/todo 1'));
    } finally {
      answer.release();
      await done;
    }
    await until(() => expect(plain(client)).toBe(true));
  });
}
