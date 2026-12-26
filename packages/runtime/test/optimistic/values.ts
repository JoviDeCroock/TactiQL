/**
 * An optimistic value on screen: shown at once, put back when the mutation fails, converged with the
 * server's value; in a list, in every page of a feed, under Graphcache's own optimistic layer, and the
 * development warnings about a value that matches nothing. Run by `suite.ts`.
 */
import { CombinedError } from '@urql/core';
import { expect, it, vi } from 'vitest';
import { connect } from '../../src/client.ts';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { toDocument, unguarded } from '../../src/index.ts';
import {
  createServer,
  gate,
  mutation,
  setDoneMutation,
  sleep,
  type Todo,
  todosQuery,
  toggleMutation,
} from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

/** Whether any text after the first one showing `now` shows `before` again. */
const flashesBack = (texts: readonly string[], now: string, before: string) => {
  const first = texts.findIndex((text) => text.includes(now));
  return first >= 0 && texts.slice(first).some((text) => text.includes(before));
};

/** The same without `optimistic`. */
const setDonePlain = mutation(
  'SetDonePlain',
  'mutation SetDonePlain($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename id done } }',
  false,
);

export function optimisticValues(suite: OptimisticSuite): void {
  const {
    view,
    h,
    refetch,
    app,
    seen,
    Todos,
    First,
    One,
    Feed,
    Mutator,
    start,
    text,
    toggle,
    doneOf,
    plain,
    todosAfter,
  } = suite;
  it('hands out the very data urql gave when no overlay is in use', async () => {
    const server = createServer();
    const client = start(server.client(), h(Todos, { key: 'todos' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    // Reading the cache in a test is safe once nothing is in flight.
    expect(unguarded(seen.query)).toBe(client.readQuery(toDocument(todosQuery), { limit: suite.run })?.data);
  });

  it('shows the optimistic value at once, then the server value, never the old one in between', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 20 : 30);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    const done = toggle('t1', true);
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // The patched data still reads like the response.
    expect(() => (seen.query as { todos: Record<string, unknown>[] }).todos[0]!.text).toThrow(/"text" was read/);
    expect(unguarded(await done)).toEqual({ __typename: 'Todo', id: 't1', done: true });
    // The overlay holds until the cache's refetch is in.
    await sleep(10);
    expect(plain(client)).toBe(false);
    await until(() => expect(plain(client)).toBe(true));
    expect(todosAfter(server, 1).length).toBe(1);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    expect(flashesBack(seen.texts, 't1:x', 't1:o')).toBe(false);
  });

  it('shows an optimistic value of api.mutation (connect(client)) in a mounted component', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 20 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = connect(client).mutation(
      toggleMutation,
      'toggleTodo',
      { id: 't2' },
      { optimistic: { id: 't2', done: true } },
    ) as Promise<unknown>;
    await until(() => expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o'));
    expect(server.answered).toBe(0);
    expect(unguarded(await done)).toEqual({ __typename: 'Todo', id: 't2', done: true });
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toBe('t1:o t2:x t3:o t4:o t5:o');
  });

  it('puts the old value back and rejects when the mutation fails', async () => {
    const server = createServer();
    // The failure waits for the refetch's answer on screen (Preact renders it after paint).
    const failure = gate();
    server.hold = (request) => (request.operation === 'ToggleMutation' ? failure.promise : undefined);
    server.fail = (request) => request.operation === 'ToggleMutation';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = toggle('t1', true);
    // Handled from the start: a failing step below reports itself, not this rejection.
    const settled = done.then(
      () => undefined,
      (reason: CombinedError) => reason,
    );
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // Data that arrives meanwhile is patched too, and refetch knows the patched root: the
    // screen renders the refetch's answer (Preact after paint), patched.
    const before = seen.query;
    await refetch(seen.query);
    await until(() => expect(seen.query).not.toBe(before));
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    failure.release();
    const error = await settled;
    expect(error?.name).toBe('CombinedError');
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  for (const order of ['before', 'while'] as const) {
    it(`keeps the overlay when a fetch sent ${order} the mutation ran swallows the refetch, and asks again`, async () => {
      const server = createServer();
      server.delay = (request) => (request.operation === 'TodosQuery' ? 60 : 10);
      const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
      seen.texts = [];
      let refetching: Promise<void> | undefined;
      if (order === 'before') {
        refetching = refetch(seen.query);
        await sleep(5);
      }
      const done = toggle('t1', true);
      if (order === 'while') {
        await sleep(2);
        refetching = refetch(seen.query);
      }
      await done;
      // The fetch answers with data from before the mutation; urql dropped the cache's refetch meanwhile.
      await refetching;
      await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
      await sleep(20);
      expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
      await until(() => expect(todosAfter(server, 1).length).toBe(1));
      await until(() => expect(plain(client)).toBe(true));
      expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
      expect(flashesBack(seen.texts, 't1:x', 't1:o')).toBe(false);
    });
  }

  it('converges on the server value when two toggles answer in reverse order', async () => {
    const server = createServer();
    let mutations = 0;
    server.delay = (request) => (request.operation === 'ToggleMutation' ? (++mutations === 1 ? 50 : 5) : 10);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    // Each literal is computed from what is on screen, the first overlay included.
    const first = toggle('t1', !doneOf('t1'));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    const second = toggle('t1', !doneOf('t1'));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const [one, two] = await Promise.all([first, second]);
    expect([(one as Todo).done, (two as Todo).done]).toEqual([true, false]);
    expect(server.todos[0]!.done).toBe(false);
    await until(() => expect(plain(client)).toBe(true));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    await sleep(50);
    expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
  });

  it('keeps the confirmed value when the refetch after the mutation fails', async () => {
    const server = createServer();
    let failing = false;
    server.delay = () => 15;
    server.fail = (request) => failing && request.operation === 'TodosQuery';
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    failing = true;
    await toggle('t1', true);
    await until(() => expect(todosAfter(server, 1).length).toBe(1));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await sleep(40);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    failing = false;
    await refetch(seen.query);
    await until(() => expect(plain(client)).toBe(true));
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    expect(flashesBack(seen.texts, 't1:x', 't1:o')).toBe(false);
  });

  it('patches a query that mounts while the mutation runs from its first result, and survives an unmount', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 60 : 5);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const done = toggle('t1', true);
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // A new query mounts, and the one that showed t1 goes away.
    view.render(app(client, [h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('first t1:x t2:o'));
    expect(seen.first.every((shown) => shown === 't1:x t2:o')).toBe(true);
    await done;
    await until(() => expect(text()).toBe('first t1:x t2:o'));
    await sleep(50);
    expect(text()).toBe('first t1:x t2:o');
    view.render(app(client, [h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('re-renders only what the overlay changes, with stable identities', async () => {
    const server = createServer();
    // The replies wait until the identities are checked: the overlays are still pending then, however slow the machine.
    const held = gate();
    server.hold = (request) => (request.operation.endsWith('Mutation') ? held.promise : undefined);
    const client = start(
      server.client(),
      h(Todos, { key: 'todos' }),
      h(One, { key: 'one' }),
      h(Mutator, { key: 'mutator' }),
    );
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:oone t2:o'));
    // Counted once mounting is over: Preact runs effects after paint (on a timer), where urql's
    // hook subscribes and renders once more. A timer set now fires after the ones set before.
    for (let last = -1; last !== seen.renders.one;) {
      last = seen.renders.one;
      await sleep(50);
    }
    const renders = seen.renders.one;
    const done = [toggle('t1', true), toggle('t3', true)];
    try {
      await until(() => expect(text()).toBe('t1:x t2:o t3:x t4:o t5:oone t2:o'));
      await sleep(10);
      expect(seen.renders.one).toBe(renders);
      // Rendering again with the same overlays hands out the same object.
      const before = seen.query;
      view.render(app(client, [h(Todos, { key: 'todos' }), h(One, { key: 'one' }), h(Mutator, { key: 'mutator' })]));
      await sleep(10);
      expect(server.answered).toBe(0);
      expect(seen.query).toBe(before);
    } finally {
      held.release();
    }
    await Promise.all(done);
    await until(() => expect(plain(client)).toBe(true));
  });

  it('patches every page of a feed and keeps the list consistent', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 30 : 5);
    start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    seen.texts = [];
    const done = [toggle('t3', true), toggle('t1', true)];
    await until(() => expect(text()).toBe('t1:x t2:o t3:x t4:o'));
    await Promise.all(done);
    await sleep(60);
    expect(text()).toBe('t1:x t2:o t3:x t4:o');
    expect(flashesBack(seen.texts, 't3:x', 't3:o')).toBe(false);
    for (const shown of seen.texts)
      expect(shown.split(' ').length).toBe(new Set(shown.split(' ').map((item) => item.slice(0, 2))).size);
  });

  it('patches the list a reloading feed keeps on screen, and takes the value back there when the mutation fails', async () => {
    const server = createServer();
    let slow = false;
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 40 : slow ? 150 : 5);
    server.fail = (request) => request.operation === 'ToggleMutation';
    start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    // `refetch(feed)` keeps the list on screen until the whole chain is in again.
    slow = true;
    const reloading = refetch(seen.feed);
    await sleep(5);
    const done = toggle('t3', true);
    await until(() => expect(text()).toBe('t1:o t2:o t3:x t4:o'), 100);
    expect(
      await done.then(
        () => 'resolved',
        () => 'rejected',
      ),
    ).toBe('rejected');
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'), 100);
    slow = false;
    await reloading;
    expect(text()).toBe('t1:o t2:o t3:o t4:o');
  });

  it('requests nothing again when the mutation fails: nothing changed on the server', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation === 'ToggleMutation' ? 20 : 5);
    server.fail = (request) => request.operation === 'ToggleMutation';
    const client = start(server.client(), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    await seen.feed!.loadMore();
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    const before = server.requests.length;
    const done = toggle('t3', true);
    await until(() => expect(text()).toBe('t1:o t2:o t3:x t4:o'));
    expect(
      await done.then(
        () => 'resolved',
        () => 'rejected',
      ),
    ).toBe('rejected');
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o'));
    await until(() => expect(plain(client)).toBe(true));
    await sleep(30);
    // The mutation only: urql's cache refetched every loaded page when the failed
    // mutation's result carried its typenames.
    expect(server.requests.slice(before).map((request) => request.operation)).toEqual(['ToggleMutation']);
  });

  it('lets Graphcache write the result, and a later write of its own show through', async () => {
    const server = createServer();
    server.delay = (request) => (request.operation.startsWith('SetDone') ? 20 : 5);
    start(server.client(graphcache()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    seen.texts = [];
    const done = seen.mutate(
      setDoneMutation,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true } },
    );
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await done;
    await sleep(20);
    expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o');
    // The cache changes the value on its own (another mutation): the overlay does not mask it.
    await seen.mutate(setDonePlain, 'setDone', { id: 't1', done: false });
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    expect(flashesBack(seen.texts.slice(0, seen.texts.indexOf('t1:o t2:o t3:o t4:o t5:o', 1)), 't1:x', 't1:o')).toBe(
      false,
    );
  });

  it("coexists with Graphcache's own optimistic layer, and the server's answer stays", async () => {
    const server = createServer();
    server.delay = (request) => (request.operation.startsWith('SetDone') ? 20 : 5);
    server.locked.add('t2');
    const exchange = graphcache({
      optimistic: { setDone: (args) => ({ __typename: 'Todo', id: args.id as string, done: args.done as boolean }) },
    });
    const client = start(server.client(exchange), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    await seen.mutate(setDoneMutation, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } });
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    // The server answers something else than both optimistic values: its answer is what stays.
    const done = seen.mutate(
      setDoneMutation,
      'setDone',
      { id: 't2', done: true },
      { optimistic: { id: 't2', done: true } },
    );
    await until(() => expect(text()).toBe('t1:x t2:x t3:o t4:o t5:o'));
    await done;
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('warns in development when an optimistic value matches nothing on screen', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await seen.mutate(
        setDoneMutation,
        'setDone',
        { id: 'new', done: true },
        { optimistic: { id: 'new', done: true } },
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/SetDoneMutation matched nothing on screen \(Todo \{"id":"new"\}\)/),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('explains an optimistic value the compiler did not see', async () => {
    const server = createServer();
    start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    expect(() =>
      seen.mutate(setDonePlain, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } }),
    ).toThrow(/SetDonePlain was called with an optimistic value the compiler did not see/);
  });
}
