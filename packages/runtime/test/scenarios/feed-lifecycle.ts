/**
 * A feed through its life: `feed.error.during` and `retry()`, the next-page chain recomputed when what it
 * reads changes, a load settled on unmount, identical feeds sharing a first page, StrictMode, and
 * refetches during a pending React transition. Run by `suite.ts`.
 */
import { expect } from 'vitest';
import type { Pages } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createServer, gate, listQuery, quiet, removeMutation, sleep, type Todo, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function feedLifecycle(suite: ScenariosSuite): void {
  const { view, h, it, startPages, startMutation, refetch, app, seen, Todos, Feed, List, start, boundary } = suite;
  it('a failed loadMore() says so in feed.error.during, and feed.retry() asks for that page again', async () => {
    const server = createServer();
    const client = start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const log = requestLog(client);
    server.fail = 1;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
    expect(seen.feed!.error).toMatchObject({ name: 'FeedError', during: 'page' });
    expect(seen.feed!.error?.message).toContain('The server is down');
    expect(log.filter((entry) => entry.outcome === 'failed').map((entry) => entry.reason)).toEqual(['page']);
    log.clear();
    await seen.feed!.retry();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    expect(seen.feed!.error).toBeUndefined();
    expect(
      log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.variables.after]),
    ).toEqual([['page', 't2']]);
    log.stop();
    view.unmount();
  });

  it('a later page the cache asked again after a mutation fails: feed.error.during names why it was asked, and retry() asks it again', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    const client = start(server, [h(List, { key: 'list' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.delay = (_number, variables) => (variables.offset === 0 ? 5 : 30);
    server.failIf = (variables) => variables.offset === 2;
    const log = requestLog(client);
    await remove('t1');
    await until(() => expect(seen.feed!.error?.message).toContain('The server is down'));
    // The reason the failed request was asked for, as the log has it.
    const failed = log.filter((entry) => entry.outcome === 'failed');
    expect(failed.map((entry) => entry.variables.offset)).toEqual([2]);
    expect(seen.feed!.error?.during).toBe(failed[0]!.reason);
    expect(['mutation', 'consistency', 'cache']).toContain(seen.feed!.error?.during);
    server.failIf = () => false;
    log.clear();
    await seen.feed!.retry();
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
    expect(seen.feed!.error).toBeUndefined();
    expect(
      log
        .filter((entry) => entry.cause?.name === 'retry' && entry.outcome === 'network')
        .map((entry) => entry.variables.offset),
    ).toEqual([2]);
    log.stop();
  });

  it('treats a partially failed later page as a failed loadMore', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.partialFailure = true;
    await seen.feed!.loadMore();
    await until(() => expect(seen.feed!.loading).toBe(false));
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
    server.partialFailure = false;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
  });

  it('recomputes the chain when a capture used in next changes', async () => {
    const server = createServer();
    function CappedList({ cap }: { cap: number }) {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) =>
          (page as Todo[]).length === 2 && (offset as number) + 2 < cap ? (offset as number) + 2 : undefined,
      );
      seen.feed = feed as Pages<unknown>;
      return h(
        'p',
        null,
        `${feed.pages
          .flat()
          .map((todo) => todo.text)
          .join(',')}${feed.hasMore ? ' +' : ''}`,
      );
    }
    const client = start(server, h(CappedList, { cap: 6 }));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    view.render(app(client, h(CappedList, { cap: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
  });

  it('settles an outstanding load on unmount', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = () => 100;
    const pending = seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    view.unmount();
    await pending;
  });

  it('keeps a cursor feed contiguous if its next cursor changes while loading', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = (_number, vars) => (vars.after === 't2' ? 100 : 10);
    const pending = seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    server.todos.shift();
    await refetch(seen.feed);
    await pending;
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
  });

  it('loads two identical feeds concurrently, then expands only the requested feed', async () => {
    const server = createServer();
    start(server, [h(Feed, { key: 'a' }), h(Feed, { key: 'b' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +t1,t2 +'));
    expect(server.requests).toHaveLength(1);
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 +t1,t2,t3,t4 +'));
  });

  // Identical feeds mounting together share the first page's request: a call site never
  // starts a request again for what it asked for before the result came in. A request
  // that starts over when another reader takes the result would loop.
  for (const cache of [true, false]) {
    for (const layout of ['one boundary', 'separate boundaries'] as const) {
      for (const count of [2, 3]) {
        for (const strict of view.StrictMode ? [false, true] : [false]) {
          it(`mounts ${count} identical feeds, ${cache ? 'with' : 'without'} a cache, under ${layout}${strict ? ', in StrictMode' : ''}`, async () => {
            const server = createServer();
            const feeds = Array.from({ length: count }, (_, index) =>
              layout === 'one boundary' ? h(Feed, { key: String(index) }) : boundary(String(index), h(Feed, null)),
            );
            const tree = app(server.client(cache), feeds);
            view.render(strict ? h(view.StrictMode, null, tree) : tree);
            await until(() => expect(view.text()).toBe('t1,t2 +'.repeat(count)));
            await sleep(50);
            const mounted = server.requests.length;
            await until(() => expect(view.text()).toBe('t1,t2 +'.repeat(count)));
            await quiet();
            expect(view.text()).toBe('t1,t2 +'.repeat(count));
            expect(server.requests).toHaveLength(mounted);
            // The request the feeds suspend on, with a cache or without: without one, page one
            // is held as the first render received it (see `open` in pages.ts), not asked again.
            expect(mounted).toBe(1);
          });
        }
      }
    }
  }

  if (view.StrictMode)
    it('keeps pages mounted and refetchable under React StrictMode', async () => {
      const server = createServer();
      start(server, h(view.StrictMode, null, h(Feed, null)));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
      server.revise('!');
      await refetch(seen.feed);
      await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
    });

  it('waits for the fresh feed result using cache-and-network', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    server.requests.length = 0;
    const held = gate();
    server.hold = () => held.promise;
    const pending = refetch(seen.feed, { requestPolicy: 'cache-and-network' });
    // Page one's answer is held until the test has looked: the list stays as it was.
    await until(() => expect(server.requests.length).toBe(1));
    await sleep(10);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    held.release();
    await pending;
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
    expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2']);
  });

  if (view.transition)
    it('refetches the query currently committed during a pending React transition', async () => {
      const server = createServer();
      const client = start(server, h(Todos, { limit: 2 }));
      await until(() => expect(view.text()).toBe('t1,t2'));
      const current = seen.query;
      server.requests.length = 0;
      server.delay = (_number, vars) => (vars.limit === 3 ? 200 : 10);
      view.transition!(() => view.render(app(client, h(Todos, { limit: 3 }))));
      await until(() => expect(server.requests.map(({ variables }) => variables.limit)).toEqual([3]));
      expect(view.text()).toBe('t1,t2');
      await refetch(current);
      expect(server.requests.map(({ variables }) => variables.limit)).toEqual([3, 2]);
    });

  if (view.transition)
    it('refetches the feed currently committed during a pending React transition', async () => {
      const server = createServer();
      const client = start(server, h(Feed, { prefix: 't' }));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      const current = seen.feed!;
      server.requests.length = 0;
      server.delay = (_number, vars) => (vars.prefix === 't1' ? 200 : 10);
      view.transition!(() => view.render(app(client, h(Feed, { prefix: 't1' }))));
      await until(() => expect(server.requests.map(({ variables }) => variables.prefix)).toEqual(['t1']));
      expect(view.text()).toBe('t1,t2 +');
      await refetch(current);
      expect(server.requests.map(({ variables }) => variables.prefix)).toEqual(['t1', 't']);
    });

  // The transition changes only what the second callback captures, so the feed stays the
  // same; the callbacks of the render that has not committed must not reach it.
  if (view.transition)
    it('refetches a feed with the callbacks committed while a transition changing them is pending', async () => {
      const server = createServer();
      const client = server.client();
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let ready = false;
      let narrowRenders = 0;
      function Sibling({ narrow }: { narrow: boolean }) {
        if (narrow && !ready) throw held;
        return null;
      }
      function Capped({ narrow }: { narrow: boolean }) {
        if (narrow) narrowRenders++;
        const feed = startPages<Todo[]>(
          listQuery,
          (offset = 0) => [{ offset, limit: 2 }, offset],
          (query) => (query as { todoList: Todo[] }).todoList,
          (page, offset) => (!narrow && (page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
        );
        seen.feed = feed as Pages<unknown>;
        return h(
          'p',
          null,
          feed.pages
            .flat()
            .map((todo) => todo.text)
            .join(','),
        );
      }
      const tree = (narrow: boolean) =>
        app(client, [h(Capped, { key: 'feed', narrow }), h(Sibling, { key: 'sibling', narrow })]);
      view.render(tree(false));
      await until(() => expect(view.text()).toBe('t1,t2'));
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
      const committed = seen.feed;
      server.requests.length = 0;
      view.transition!(() => view.render(tree(true)));
      await until(() => expect(narrowRenders).toBeGreaterThan(0));
      expect(view.text()).toBe('t1,t2,t3,t4');
      server.revise('!');
      try {
        await refetch(committed);
        await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4!'));
        expect(server.requests.map(({ variables }) => variables.offset)).toEqual([0, 2]);
      } finally {
        ready = true;
        release();
      }
      // Once the transition commits, its callback cuts the list after the first page.
      await until(() => expect(view.text()).toBe('t1!,t2!'));
    });

  // `partial` is the committed render's: a transition that renders the feed with
  // `partial: true` and does not commit (a sibling suspends) leaves a refetch's answer with
  // errors a failure (the refetch rejects), the pages on screen kept.
  if (view.transition)
    it("a feed's partial option is the committed render's while a transition changing it is pending", async () => {
      const server = createServer();
      const client = server.client();
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let ready = false;
      let partialRenders = 0;
      // Its text says when the transition committed: the render with `partial: true` is on screen.
      function Sibling({ partial }: { partial: boolean }) {
        if (partial && !ready) throw held;
        return partial ? h('i', null, ' (partial)') : null;
      }
      function Partial({ partial }: { partial: boolean }) {
        if (partial) partialRenders++;
        return h(Feed, { partial });
      }
      const tree = (partial: boolean) =>
        app(client, [h(Partial, { key: 'feed', partial }), h(Sibling, { key: 'sibling', partial })]);
      view.render(tree(false));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      const committed = seen.feed;
      view.transition!(() => view.render(tree(true)));
      await until(() => expect(partialRenders).toBeGreaterThan(0));
      server.partialFailure = true;
      const log = requestLog(client);
      try {
        await expect(refetch(committed)).rejects.toThrow();
        // The answer (with its error) is in, and the transition is still pending: the pages stay.
        await until(() => expect(log.map((entry) => [entry.reason, entry.outcome])).toEqual([['refetch', 'network']]));
        expect({ text: view.text(), partialRenders: partialRenders > 0 }).toEqual({
          text: 't1,t2 +',
          partialRenders: true,
        });
      } finally {
        log.stop();
        ready = true;
        release();
      }
      // Committed, it holds: the answer's data shows with its errors.
      await until(() => expect(view.text()).toBe('t1,t2 + (partial)'));
      await refetch(seen.feed);
      await until(() => expect(view.text()).toBe(',t2 + (partial)'));
    });
}
