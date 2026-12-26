/**
 * On one cache: overlapping edits and typed patches that settle when one fails, a stale query whose
 * request failed, a detail screen of a removed object, a feed's pages after a removal or an insert,
 * and queries and feeds that mount again after a patch. Run by `suite.ts`, once for each cache.
 */
import { expect } from 'vitest';
import { temporaryId, type Pages } from '../../src/index.ts';
import { afterCacheExchange } from '../../src/reasons.ts';
import { createServer, gate, show, sleep } from '../optimistic.ts';
import { until } from '../scenarios.ts';
import {
  addTodo,
  archive,
  type Connection,
  deleteTodo,
  events,
  feedQuery,
  saveTodo,
  setDoneOptimistic,
} from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function settling(
  suite: CacheSuite,
  label: CacheSuite['caches'][number][0],
  exchange: CacheSuite['caches'][number][1],
): void {
  const {
    view,
    h,
    mirrored,
    it,
    startPages,
    app,
    seen,
    Todos,
    First,
    Feed,
    Mutator,
    Detail,
    Events,
    start,
    text,
    plain,
    after,
    ALL,
  } = suite;
  for (const firstFails of [false, true]) {
    for (const newerFirst of [false, true]) {
      it(`settles two overlapping edits when the ${firstFails ? 'first' : 'second'} fails and the ${newerFirst ? 'newer' : 'older'} replies first (${label})`, async () => {
        const server = createServer();
        const first = gate(),
          second = gate();
        server.hold = ({ operation, variables }) =>
          operation === 'SetDoneOptimistic' ? (variables.done === true ? first.promise : second.promise) : undefined;
        server.fail = ({ operation, variables }) => operation === 'SetDoneOptimistic' && variables.done === firstFails;
        const client = server.client(exchange());
        start(client, h(Todos, { key: 'todos' }), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe(`${ALL}feed t1:o t2:o`));
        const older = seen
          .mutate(setDoneOptimistic, 'setDone', { id: 't1', done: true }, { optimistic: { id: 't1', done: true } })
          .catch((error) => error);
        await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofeed t1:x t2:o'));
        const newer = seen
          .mutate(setDoneOptimistic, 'setDone', { id: 't1', done: false }, { optimistic: { id: 't1', done: false } })
          .catch((error) => error);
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
      start(
        client,
        h(Todos, { key: 'todos' }),
        h(First, { key: 'first' }),
        h(Feed, { key: 'feed' }),
        h(Mutator, { key: 'mutator' }),
      );
      await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
      const done = seen
        .mutate(
          archive,
          'archive',
          { id: 't1' },
          {
            optimistic: [
              { __typename: 'Todo', id: 't1', done: true },
              { __typename: 'Todo', id: 't2', done: true },
            ],
          },
        )
        .catch((error) => error);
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
      if (!fails)
        expect(
          server.requests
            .filter(({ after }) => after)
            .map(({ operation }) => operation)
            .sort(),
        ).toEqual(['Feed_feedPagesQuery', 'FirstQuery', 'TodosQuery']);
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
      await seen.mutate(
        archive,
        'archive',
        { id: 't1' },
        { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
      );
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
    const client = start(
      server.client(exchange()),
      h(Detail, { key: 'detail', id: 't1' }),
      h(Mutator, { key: 'mutator' }),
    );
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
    await seen.mutate(
      deleteTodo,
      'deleteTodo',
      { id: 't1' },
      { remove: { __typename: 'Todo', id: 't1' }, refetch: false },
    );
    await sleep(60);
    expect(after(server, 'TodoQuery', 1)).toEqual([]);
  });

  for (const [change, run, shown, cursors] of [
    [
      'a removal from page one',
      () => seen.mutate(deleteTodo, 'deleteTodo', { id: 't1' }, { remove: { __typename: 'Todo', id: 't1' } }),
      'feed t2:o t3:o t4:o t5:o',
      [null, 't3'],
    ],
    [
      'an insert at the start',
      () =>
        seen.mutate(
          addTodo,
          'addTodo',
          { text: 'new' },
          {
            insert: {
              into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' },
              value: { __typename: 'Todo', id: temporaryId(), done: false },
            },
          },
        ),
      'feed t6:o t1:o t2:o t3:o t4:o t5:o',
      [null, 't1', 't3'],
    ],
  ] as const) {
    // (Into a `{ previous }` feed the insert is an append, and asks nothing.)
    it.skipIf(mirrored && change.startsWith('an insert'))(
      `asks each page of a cursor feed once after ${change}, with the cursor of the page before it (${label})`,
      async () => {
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
      },
    );
  }

  // (Into a `{ previous }` feed an insert at the start is an append, and asks nothing.)
  it.skipIf(mirrored)(
    `asks the pages after page one once after an insert at the start, when the server put the row elsewhere and page one has the same members (${label})`,
    async () => {
      const server = createServer();
      const add = gate();
      server.hold = ({ operation }) => (operation === 'AddMutation' ? add.promise : undefined);
      start(server.client(exchange()), h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('feed t1:o t2:o'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o t5:o'));
      const added = seen.mutate(
        addTodo,
        'addTodo',
        { text: 'new' },
        {
          insert: {
            into: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' },
            value: { __typename: 'Todo', id: temporaryId(), done: false },
          },
        },
      );
      await until(() => expect(server.todos[0]?.id).toBe('t6'));
      // The server's list has the new row at its end: page one comes back as it was.
      server.todos.push(server.todos.shift()!);
      add.release();
      await added;
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:o t4:o t5:o t6:o'));
      await sleep(80);
      expect(after(server, 'Feed_feedPagesQuery', 1).map(({ variables }) => variables.after)).toEqual([
        null,
        't2',
        't4',
      ]);
    },
  );

  // (Into a `{ previous }` feed an insert at the start is an append, and asks nothing.)
  it.skipIf(mirrored)(
    `two instances of a feed show an insert at the start, page one held after the mutation, and ask each page once (${label})`,
    async () => {
      const server = createServer();
      const pageOne = gate();
      server.hold = ({ operation, variables, after }) =>
        operation === 'Feed_feedPagesQuery' && variables.after === null && after > 0 ? pageOne.promise : undefined;
      const feeds: Record<string, Pages<Connection>> = {};
      function Twin({ name }: { name: string }) {
        const feed = (startPages as (...args: unknown[]) => Pages<Connection>)(
          feedQuery,
          (after: string | null = null) => [{ first: 2, after }, after],
          (data: unknown) => (data as { todoPages: Connection }).todoPages,
          (page: unknown) =>
            (page as Connection).pageInfo.hasNextPage ? (page as Connection).pageInfo.endCursor : undefined,
        );
        feeds[name] = feed;
        return h('p', null, `${name} ${show(feed.pages.flatMap((page) => page.edges).map((edge) => edge.node))}`);
      }
      start(
        server.client(exchange()),
        h(Twin, { key: 'a', name: 'a' }),
        h(Twin, { key: 'b', name: 'b' }),
        h(Mutator, { key: 'mutator' }),
      );
      await until(() => expect(text()).toBe('a t1:o t2:ob t1:o t2:o'));
      await feeds.a!.loadMore();
      await feeds.b!.loadMore();
      await until(() => expect(text()).toBe('a t1:o t2:o t3:o t4:ob t1:o t2:o t3:o t4:o'));
      try {
        await seen.mutate(
          addTodo,
          'addTodo',
          { text: 'new' },
          {
            insert: {
              into: { feed: feeds.a, type: 'Todo', edge: 'TodoEdge' },
              value: { __typename: 'Todo', id: temporaryId(), done: false },
            },
          },
        );
        await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(1));
        pageOne.release();
        await until(() => expect(text()).toBe('a t6:o t1:o t2:o t3:ob t6:o t1:o t2:o t3:o'));
        await sleep(80);
        expect(after(server, 'Feed_feedPagesQuery', 1).map(({ variables }) => variables.after)).toEqual([null, 't1']);
      } finally {
        pageOne.release();
      }
    },
  );

  it(`asks the network exactly once for a query that mounts again after a patch (${label})`, async () => {
    const server = createServer();
    const client = server.client(exchange());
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
    view.render(app(client, [h(First, { key: 'first' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe('first t1:x t2:o'));
    await until(() =>
      expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([
        0, 1,
      ]),
    );
    await sleep(60);
    expect(server.requests.filter(({ operation }) => operation === 'FirstQuery').map(({ after }) => after)).toEqual([
      0, 1,
    ]);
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
    const done = seen
      .mutate(
        addTodo,
        'addTodo',
        { text: 'a' },
        {
          insert: {
            into: { feed: seen.feed, edge: 'TodoEdge', type: 'Todo' },
            value: { __typename: 'Todo', id, done: false },
            at: 'end',
          },
        },
      )
      .catch((error) => error);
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
    const client = start(
      server.client(exchange()),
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
      { id: 't1', done: true, other: 't2' },
      { optimistic: { todo: { id: 't1', done: true } } },
    );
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
    await seen.mutate(
      addTodo,
      'addTodo',
      { text: 'a' },
      { insert: { into: { feed: seen.feed, edge: 'TodoEdge', type: 'Todo' }, value, at: 'end' }, refetch: [] },
    );
    await until(() => expect(text()).toBe('feed t6:o t1:o'));
    await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(1));
    await sleep(70);
    expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(1);
  });

  it(`patches two queries and a loaded feed with one subscription event, requesting nothing (${label})`, async () => {
    const server = createServer();
    const transport = events();
    start(
      server.client(exchange(), transport.exchange),
      h(Todos, { key: 'todos' }),
      h(First, { key: 'first' }),
      h(Feed, { key: 'feed' }),
      h(Events, { key: 'events' }),
    );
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
    const children = [
      h(Todos, { key: 'todos' }),
      h(First, { key: 'first' }),
      h(Feed, { key: 'feed' }),
      h(Mutator, { key: 'mutator' }),
    ];
    start(client, ...children);
    await until(() => expect(text()).toBe(`${ALL}first t1:o t2:ofeed t1:o t2:o`));
    view.render(app(client, [h(Mutator, { key: 'mutator' })]));
    await until(() => expect(text()).toBe(''));
    await seen.mutate(
      archive,
      'archive',
      { id: 't1' },
      { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
    );
    view.render(app(client, children));
    await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ofirst t1:x t2:ofeed t1:x t2:o'));
    const asked = (operation: string) =>
      server.requests.filter((request) => request.operation === operation).map(({ after }) => after);
    for (const operation of ['TodosQuery', 'FirstQuery', 'Feed_feedPagesQuery'])
      await until(() => expect(asked(operation), operation).toEqual([0, 1]));
    // Once: nothing more comes.
    await sleep(30);
    for (const operation of ['TodosQuery', 'FirstQuery', 'Feed_feedPagesQuery'])
      expect(asked(operation), operation).toEqual([0, 1]);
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
    const asked = () =>
      server.requests.filter((request) => request.operation === 'Feed_feedPagesQuery').map(({ after }) => after);
    const answer = gate();
    server.hold = (request) =>
      request.operation === 'Feed_feedPagesQuery' && request.after >= 1 ? answer.promise : undefined;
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
      await seen.mutate(
        archive,
        'archive',
        { id: 't1' },
        { optimistic: { __typename: 'Todo', id: 't1', done: true }, refetch: false },
      );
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
