/**
 * A mutation's result on screen: it patches every query that shows its objects before the refetch
 * answers, `refetch` names the types asked again, a payload wrapper's object is confirmed by identity,
 * a first load renders once per answer, and a typed patch of a scalar result. Run by `suite.ts`.
 */
import { cacheExchange } from '@urql/core';
import { expect, vi } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { createServer, gate, sleep } from '../optimistic.ts';
import { painted } from '../preact-frames.ts';
import { until } from '../scenarios.ts';
import { archive, archivePlain, saveTodo, setDone, setDoneOptimistic } from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function results(suite: CacheSuite): void {
  const { view, h, it, app, seen, Todos, First, Feed, Mutator, start, text, plain, after, ALL } = suite;
  it("patches every query that shows a mutation result's objects before the refetch answers", async () => {
    const server = createServer();
    // Every refetch, the feed's pages included, takes longer than the patch may.
    server.delay = (request) => (request.operation.endsWith('Query') && request.after > 0 ? 250 : 5);
    const client = start(
      server.client(),
      h(Todos, { key: 'todos' }),
      h(Feed, { key: 'feed' }),
      h(Mutator, { key: 'mutator' }),
    );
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
      start(
        server.client(exchange === 'Graphcache' ? graphcache() : cacheExchange),
        h(Todos, { key: 'todos' }),
        h(Feed, { key: 'feed' }),
        h(Mutator, { key: 'mutator' }),
      );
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
    const done = seen.mutate(
      saveTodo,
      'saveTodo',
      { id: 't1', done: true, other: 'none' },
      { optimistic: { todo: { id: 't1', done: true } } },
    );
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
    await seen.mutate(
      saveTodo,
      'saveTodo',
      { id: 't1', done: true, other: 't2' },
      { optimistic: { todo: { id: 't1', done: true } } },
    );
    await until(() => expect(text()).toBe(ALL));
    await until(() => expect(plain(client)).toBe(true));
  });

  it('keeps an overlapping edit of the same object when a payload wrapper comes back without it', async () => {
    const server = createServer();
    const wrapper = gate();
    const edit = gate();
    server.hold = (request) =>
      request.operation === 'SaveMutation'
        ? wrapper.promise
        : request.operation === 'SetDoneOptimistic'
          ? edit.promise
          : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    server.locked.add('t1');
    const saved = seen.mutate(
      saveTodo,
      'saveTodo',
      { id: 't1', done: true, other: 'none' },
      { optimistic: { todo: { id: 't1', done: true } } },
    );
    const edited = seen.mutate(
      setDoneOptimistic,
      'setDone',
      { id: 't1', done: true },
      { optimistic: { id: 't1', done: true } },
    );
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
  for (const [label, exchange] of [
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const) {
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
    server.hold = (request) =>
      request.operation === 'ArchiveMutation'
        ? held.promise
        : request.operation === 'TodosQuery' && request.after >= 1
          ? refetched.promise
          : undefined;
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe(ALL));
    // What renders from the mutation on (the first load may render more than once under load).
    const from = seen.texts.length;
    const done = seen.mutate(
      archive,
      'archive',
      { id: 't4' },
      { optimistic: { __typename: 'Todo', id: 't4', done: true } },
    );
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
    await expect(
      seen.mutate(archive, 'archive', { id: 't4' }, { optimistic: { __typename: 'Todo', id: 't4', done: true } }),
    ).rejects.toThrow(/down/);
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
    await seen.mutate(
      archive,
      'archive',
      { id: 't1' },
      { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
    );
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
    view.render(app(client, [h(Todos, { key: 'todos' }), h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofirst t1:x t2:o'));
    await until(() => expect(after(server, 'FirstQuery', 1)).toHaveLength(1));
    await sleep(40);
    expect(after(server, 'FirstQuery', 1)).toHaveLength(1);
    expect(after(server, 'TodosQuery', 1)).toEqual([]);
  });
}
