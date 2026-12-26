/**
 * The rule of what is asked again after an insert: the feed it goes into and not a detail view of
 * another todo, a feed under the rule, and a query's list under the rule with the `stableUnder` its
 * definition declares. Run by `suite.ts`.
 */
import { cacheExchange } from '@urql/core';
import { expect, vi } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { temporaryId, type OperationArtifact } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createServer, sleep } from '../optimistic.ts';
import { painted } from '../preact-frames.ts';
import { until } from '../scenarios.ts';
import {
  addTodo,
  feedByDone,
  listByDone,
  listRuled,
  listStable,
  rename,
  setDone,
  setDoneKeyOnly,
  setDoneOptimistic,
} from './artifacts.ts';
import type { CacheSuite } from './suite.ts';

export function refetchRule(suite: CacheSuite): void {
  const { h, mirrored, bindings, it, describe, seen, Feed, List, Mutator, Detail, start, text, after, ALL } = suite;
  for (const exchange of ['document cache', 'Graphcache'] as const) {
    it(`asks the feed an insert goes into, and leaves a detail view of another todo alone (${exchange})`, async () => {
      const server = createServer();
      const client = start(
        server.client(exchange === 'Graphcache' ? graphcache() : cacheExchange),
        h(Feed, { key: 'feed' }),
        h(Detail, { key: 'detail', id: 't5' }),
        h(Mutator, { key: 'mutator' }),
      );
      await until(() => expect(text()).toBe('feed t1:o t2:odetail t5:o'));
      // Preact runs a mount's effects after the next frame: the views register then.
      await painted();
      const log = requestLog(client);
      await seen.mutate(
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
      expect(mutation.skipped).toEqual(
        exchange === 'Graphcache'
          ? undefined
          : [
              ...(appended
                ? [
                    {
                      operation: 'Feed_feedPagesQuery',
                      variables: { after: null, first: 2 },
                      rule: 'appended at the end of a { previous } feed',
                    },
                  ]
                : []),
              { operation: 'TodoQuery', variables: { id: 't5' }, rule: 'holds none of its objects' },
            ],
      );
      log.stop();
    });
  }

  describe('a feed under the refetch rule', () => {
    /** The feed with three pages loaded: t1 t2, t3 t4, t5. */
    const loaded = async (
      exchange: typeof cacheExchange,
      props: { ruled?: boolean | OperationArtifact; stableUnder?: string[] },
    ) => {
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
    const pages = (log: ReturnType<typeof requestLog>) =>
      log.filter((entry) => entry.operation === 'Feed_feedPagesQuery' && entry.kind === 'page');
    const skippedPages = (log: ReturnType<typeof requestLog>) =>
      (log.find((entry) => entry.kind === 'mutation')!.skipped ?? [])
        .filter((entry) => entry.operation === 'Feed_feedPagesQuery')
        .map((entry) => `${(entry.variables as { after: string | null }).after} ${entry.rule}`);

    it('leaves the pages alone when the result changes only a field the feed names in stableUnder, of an item it holds', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:o t5:o'));
      await sleep(80);
      expect(after(server, 'Feed_feedPagesQuery', 1)).toEqual([]);
      expect(skippedPages(log)).toEqual([
        'null holds none of its objects',
        't2 patched',
        't4 holds none of its objects',
      ]);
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
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(
        Array(3).fill('list of Todo (Todo.text is not in stableUnder)'),
      );
      await sleep(80);
      // A new todo, without an insert: it may belong in the feed.
      log.clear();
      await seen.mutate(addTodo, 'addTodo', { text: 'new' });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 2)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(
        Array(3).fill('list of Todo (Todo t6 is not in the feed)'),
      );
      log.stop();
    });

    it('asks every page when the mutation returns an item it holds with only its key: it can have changed it', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      await seen.mutate(setDoneKeyOnly, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(
        Array(3).fill('list of Todo (Todo t3 is returned with only its key)'),
      );
      await until(() => expect(text()).toBe('feed t1:o t2:o t3:x t4:o t5:o'));
      log.stop();
    });

    it("compares the result with the server's last answer, not with the optimistic value on screen: a field it shows outside stableUnder asks every page", async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['text'] });
      // The value guessed what the server answers: on screen the item already has it.
      await seen.mutate(
        setDoneOptimistic,
        'setDone',
        { id: 't3', done: true },
        { optimistic: { id: 't3', done: true } },
      );
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(
        Array(3).fill('list of Todo (Todo.done is not in stableUnder)'),
      );
      log.stop();
    });

    it('never takes a field the feed is paged by as stable: the server filters by it', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: feedByDone, stableUnder: ['done'] });
      await seen.mutate(setDone, 'setDone', { id: 't3', done: true });
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1)).toHaveLength(3));
      expect(pages(log).map((entry) => entry.cause?.rule)).toEqual(
        Array(3).fill('list of Todo (the feed is paged by done)'),
      );
      log.stop();
    });

    it('asks the pages that hold what a mutation removes from the feed, whatever stableUnder says', async () => {
      const { server, log } = await loaded(cacheExchange, { ruled: true, stableUnder: ['done'] });
      // As the compiler writes `remove: { from: feed, value: todo }`: the server took it out of the feed.
      await seen.mutate(
        setDone,
        'setDone',
        { id: 't3', done: true },
        {
          remove: {
            from: { feed: seen.feed, type: 'Todo', edge: 'TodoEdge' },
            value: { __typename: 'Todo', id: 't3' },
          },
        },
      );
      await until(() => expect(after(server, 'Feed_feedPagesQuery', 1).length).toBeGreaterThan(0));
      await sleep(80);
      expect(
        pages(log).find((entry) => (entry.variables as { after: string | null }).after === 't2')?.cause?.rule,
      ).toBe('Todo removed');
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
    const asked = (log: ReturnType<typeof requestLog>) =>
      log
        .filter((entry) => entry.operation === 'ListQuery' && entry.kind !== 'mutation')
        .map((entry) => entry.cause?.rule);
    const skipped = (log: ReturnType<typeof requestLog>) =>
      (log.find((entry) => entry.kind === 'mutation')!.skipped ?? [])
        .filter((entry) => entry.operation === 'ListQuery')
        .map((entry) => entry.rule);
    const refetch = (target: unknown) =>
      (bindings as unknown as { refetch(target: unknown): Promise<void> }).refetch(target);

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
      expect(said[0]).toContain(
        'ListQuery declares stableUnder naming Todo.done, and was left alone after SetDoneResult changed it',
      );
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
