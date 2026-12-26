/**
 * Loads of a feed that overlap: `loadMore` during a refetch, a refetch during `loadMore`, pages answered
 * with neither data nor errors, a refresh of overlapping pages that fails, and page functions that
 * return an object holding the list. Run by `suite.ts`.
 */
import { expect } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import type { OperationArtifact, Pages } from '../../src/index.ts';
import { artifact, createServer, gate, listQuery, sleep, steady, type Todo, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function overlappingLoads(suite: ScenariosSuite): void {
  const { view, h, it, startPages, isStale, refetch, app, seen, Todos, Feed, List, start } = suite;
  it('keeps an offset feed contiguous if loadMore overlaps a refetch', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.requests.length = 0;
    const earlier = gate();
    const before = server.responses;
    server.hold = (_number, vars) => (vars.offset === 4 ? undefined : earlier.promise);
    seen.renders = [];
    const refreshed = refetch(seen.feed);
    await until(() => expect(server.requests).toHaveLength(1));
    const more = seen.feed!.loadMore();
    // The new page answers before the insertion. The two refetched pages
    // see the insertion, however long a render took in between.
    try {
      await until(() => expect(server.responses).toBe(before + 1));
      server.todos.unshift({ id: 't0', text: 't0' });
    } finally {
      earlier.release();
    }
    await Promise.all([refreshed, more]);
    await steady(() => {
      expect(seen.feed!.loading).toBe(false);
      expect(view.text()).toBe('t0,t1,t2,t3,t4,t5 +');
    }, 50);
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
  });
  it('keeps the previous query data on a refetch with partial GraphQL errors', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.revise('!');
    server.partialFailure = true;
    await expect(refetch(seen.query)).rejects.toMatchObject({ name: 'QueryError' });
    await sleep(50);
    expect(view.text()).toBe('t1,t2');
  });

  for (const [name, Component, key, first, third] of [
    ['offset', List, 'offset', 0, 4],
    ['cursor', Feed, 'after', null, 't4'],
  ] as const) {
    it(`loadMore during a refetch resolves once its page is shown (${name} feed)`, async () => {
      const server = createServer();
      start(server, h(Component, null));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      server.requests.length = 0;
      const earlier = gate();
      const before = server.responses;
      server.hold = (_number, vars) => (vars[key] === third ? undefined : earlier.promise);
      const refreshed = refetch(seen.feed);
      await until(() => expect(server.requests.some(({ variables }) => variables[key] === first)).toBe(true));
      let shown: string | undefined;
      const more = seen.feed!.loadMore().then(() => void (shown = view.text()));
      try {
        await until(() => expect(server.responses).toBe(before + 1));
        expect(server.requests.some(({ variables }) => variables[key] === third)).toBe(true);
        // The third page answered, but the refetched pages before it are not in yet.
        await steady(() => {
          expect(shown).toBeUndefined();
          expect(seen.feed!.loading).toBe(true);
        }, 40);
      } finally {
        earlier.release();
      }
      await Promise.all([more, refreshed]);
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
      expect(seen.feed!.loading).toBe(false);
    });
  }

  it('loadMore during a refetch that fails resolves with the list as it was', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const earlier = gate();
    const before = server.responses;
    server.hold = (_number, vars) => (vars.offset === 0 ? earlier.promise : undefined);
    server.failIf = (vars) => vars.offset === 0;
    const refreshed = refetch(seen.feed).then(
      () => 'resolved',
      () => 'rejected',
    );
    const more = seen.feed!.loadMore();
    try {
      await until(() => expect(server.responses).toBe(before + 1));
    } finally {
      earlier.release();
    }
    expect(await refreshed).toBe('rejected');
    await more;
    expect(view.text()).toBe('t1,t2 +');
  });

  it('a refetch that overlaps loadMore asking again for a shown page that failed rejects when that page fails again', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.partialFailure = true;
    await expect(refetch(seen.feed)).rejects.toMatchObject({ name: 'QueryError' });
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    server.delay = () => 30;
    const more = seen.feed!.loadMore().then(() => 'settled');
    const refreshed = refetch(seen.feed).then(
      () => 'resolved',
      () => 'rejected',
    );
    expect(await Promise.all([more, refreshed])).toEqual(['settled', 'rejected']);
    expect(view.text()).toMatch(/^t1,t2,t3,t4 \+/);
  });

  // A page answered with neither data nor errors failed like any other: one request, the
  // list as it was, `feed.error`, and the next `loadMore()` or `refetch(feed)` asks again.
  for (const cacheName of ['document cache', 'Graphcache'] as const) {
    const clientOf = (server: ReturnType<typeof createServer>) =>
      server.client(cacheName === 'Graphcache' ? graphcache() : true);
    const pageRequests = (server: ReturnType<typeof createServer>) =>
      server.requests
        .filter(({ operation }) => operation === 'Feed_feedPagesQuery')
        .map(({ variables }) => variables.after ?? null);

    it(`${cacheName}: a later page answered with neither data nor errors is asked once, shows feed.error, and loadMore() asks again`, async () => {
      const server = createServer();
      let empty = true;
      server.emptyIf = (variables) => empty && variables.after === 't2';
      seen.renders = [];
      view.render(app(clientOf(server), h(Feed, null)));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2 + !'));
      await sleep(30);
      expect(view.text()).toBe('t1,t2 + !');
      expect(pageRequests(server)).toEqual([null, 't2']);
      empty = false;
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      expect(pageRequests(server)).toEqual([null, 't2', 't2']);
    });

    for (const which of ['page one', 'page two'] as const) {
      it(`${cacheName}: a refetch whose ${which} is answered with neither data nor errors keeps the list and rejects`, async () => {
        const server = createServer();
        seen.renders = [];
        view.render(app(clientOf(server), h(Feed, null)));
        await until(() => expect(view.text()).toBe('t1,t2 +'));
        await seen.feed!.loadMore();
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
        const before = pageRequests(server).length;
        let empty = true;
        server.emptyIf = (variables) =>
          empty && (which === 'page one' ? variables.after == null : variables.after === 't2');
        const refreshed = refetch(seen.feed).then(
          () => 'resolved',
          (error: Error) => error.message,
        );
        // During refetch(feed) its promise rejects instead of setting feed.error.
        expect(await refreshed).toContain('neither data nor errors');
        expect(view.text()).toBe('t1,t2,t3,t4 +');
        await until(() =>
          expect(pageRequests(server).slice(before)).toEqual(which === 'page one' ? [null] : [null, 't2']),
        );
        await sleep(30);
        // Asked once: the failure stops the chain until someone asks again.
        expect(pageRequests(server).slice(before)).toEqual(which === 'page one' ? [null] : [null, 't2']);
        empty = false;
        await refetch(seen.feed);
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      });
    }
  }

  // A refresh the feed starts by itself (its pages overlapped) that fails shows in
  // `feed.error`, and `refetch(feed)` asks again. A `refetch(feed)` that joins it while it
  // runs makes it its own: the failure rejects that call instead, as for its own refetch.
  for (const cacheName of ['document cache', 'Graphcache'] as const) {
    for (const joined of [false, true]) {
      it(`${cacheName}: the refresh of overlapping pages that fails ${joined ? 'rejects the refetch(feed) that joined it' : 'shows in feed.error, and refetch(feed) asks again'}`, async () => {
        const server = createServer();
        let failing = false;
        server.failIf = (variables) => failing && variables.offset === 0;
        server.delay = (_number, variables) => (failing && variables.offset === 0 ? 60 : 5);
        function Errored() {
          const feed = startPages<Todo[]>(
            listQuery,
            (offset = 0) => [{ offset, limit: 2 }, offset],
            (query) => (query as { todoList: Todo[] }).todoList,
            (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
          );
          seen.feed = feed as Pages<unknown>;
          return h(
            'p',
            null,
            `${feed.pages
              .flat()
              .map((todo) => todo.text)
              .join(',')}${feed.error ? ` ! ${feed.error.message}` : ''}`,
          );
        }
        view.render(app(server.client(cacheName === 'Graphcache' ? graphcache() : true), h(Errored, null)));
        await until(() => expect(view.text()).toBe('t1,t2'));
        // A todo ahead of the list: page two ([t2, t3]) overlaps page one.
        server.todos.unshift({ id: 't0', text: 't0' });
        failing = true;
        await seen.feed!.loadMore();
        await until(() => expect(isStale(seen.feed)).toBe(true));
        const refreshed = joined
          ? refetch(seen.feed).then(
              () => 'resolved',
              (error: Error) => `rejected: ${error.message}`,
            )
          : undefined;
        await until(() => expect(isStale(seen.feed)).toBe(false), 1000);
        await sleep(20);
        if (joined) {
          expect(await refreshed).toMatch(/^rejected: .*The server is down/);
          expect(view.text()).toBe('t1,t2,t3');
        } else {
          // The list stays, each object once, and says that the refresh failed.
          expect(view.text()).toMatch(/^t1,t2,t3 ! .*The server is down/);
        }
        failing = false;
        await refetch(seen.feed);
        await until(() => expect(view.text()).toBe('t0,t1,t2,t3'));
      });
    }
  }

  // A page function that returns an object holding its list (or lists), or a list made of
  // its items: each object shows once, and pages that overlap are asked for again. The list
  // is found in the value by identity, and where it is not there as the data has it (a
  // `.map` to new objects), at the places the compiler says the pages operation selects lists.
  {
    const twoLists = artifact(
      'Two_twoPagesQuery',
      'query Two_twoPagesQuery($offset: Int!, $limit: Int!) { a: todoList(offset: $offset, limit: $limit) { __typename id text } ' +
        'b: todoList(offset: $offset, limit: $limit) { __typename id text } }',
    );
    type Lists = { todoList: Todo[]; a: Todo[]; b: Todo[] };
    const shapes: [
      name: string,
      query: OperationArtifact,
      page: (data: Lists, offset: number) => unknown,
      rows: (value: unknown) => Todo[][],
    ][] = [
      ['{ list }', listQuery, (data) => ({ list: data.todoList }), (value) => [(value as { list: Todo[] }).list]],
      [
        '{ items, total }',
        listQuery,
        (data) => ({ items: data.todoList, total: data.todoList.length }),
        (value) => [(value as { items: Todo[] }).items],
      ],
      ['a tuple', listQuery, (data, offset) => [data.todoList, offset], (value) => [(value as [Todo[], number])[0]]],
      [
        'a list made of its items (filter)',
        listQuery,
        (data) => data.todoList.filter(() => true),
        (value) => [value as Todo[]],
      ],
      [
        'two lists',
        twoLists,
        (data) => ({ a: data.a, b: data.b }),
        (value) => [(value as { a: Todo[] }).a, (value as { b: Todo[] }).b],
      ],
      [
        'new objects (map), at the lists the compiler names',
        { ...listQuery, lists: [['todoList']] },
        (data) => data.todoList.map((todo) => ({ ...todo })),
        (value) => [value as Todo[]],
      ],
    ];
    for (const cacheName of ['document cache', 'Graphcache'] as const) {
      for (const [shape, query, page, rows] of shapes) {
        it(`${cacheName}: a page function that returns ${shape} shows each object once and asks overlapping pages again`, async () => {
          const server = createServer();
          function Wrapped() {
            const feed = startPages<unknown>(
              { ...query, keys: { Todo: ['id'] } },
              (offset = 0) => [{ offset, limit: 2 }, offset],
              (data, offset) => page(data as Lists, offset as number),
              (value, offset) => (rows(value)[0]!.length === 2 ? (offset as number) + 2 : undefined),
            );
            seen.feed = feed as Pages<unknown>;
            const lists = feed.pages.map(rows);
            const text = lists[0]
              ?.map((_, index) =>
                lists
                  .flatMap((pageLists) => pageLists[index]!)
                  .map((todo) => todo.text)
                  .join(','),
              )
              .join('|');
            return h('p', null, `${text ?? ''}${feed.hasMore ? ' +' : ''}`);
          }
          view.render(app(server.client(cacheName === 'Graphcache' ? graphcache() : true), h(Wrapped, null)));
          const both = (text: string) => (query === twoLists ? `${text}|${text.replace(' +', '')}` : text);
          await until(() => expect(view.text()).toBe(query === twoLists ? 't1,t2|t1,t2 +' : 't1,t2 +'));
          // A todo ahead of the list: page two ([t2, t3]) overlaps page one.
          server.todos.unshift({ id: 't0', text: 't0' });
          const before = server.requests.length;
          await seen.feed!.loadMore();
          await until(() =>
            expect(view.text()).toBe(query === twoLists ? 't0,t1,t2,t3|t0,t1,t2,t3 +' : 't0,t1,t2,t3 +'),
          );
          expect(view.text()).not.toBe(both('t1,t2,t2,t3 +'));
          // Page two, then both pages again: the refresh of pages that overlap.
          expect(server.requests.slice(before).map(({ variables }) => variables.offset)).toEqual([2, 0, 2]);
        });
      }
    }
  }
}
