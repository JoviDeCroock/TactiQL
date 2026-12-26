/**
 * A feed's pages: the first suspends and `loadMore` appends, a failed page keeps the others, a change of
 * variables starts over, a mutation or the server moving rows keeps the pages consistent, and
 * `refetch(feed)` reloads every page. Run by `suite.ts`.
 */
import type { CombinedError } from '@urql/core';
import { expect } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import type { OperationArtifact, Pages } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import {
  createServer,
  feedQuery,
  gate,
  listQuery,
  mirror,
  quiet,
  removeMutation,
  sleep,
  type Todo,
  until,
} from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

const renameMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RenameMutation',
  id: 'rename',
  document:
    'mutation RenameMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }',
};

export function feeds(suite: ScenariosSuite): void {
  const {
    view,
    through,
    h,
    it,
    startPages,
    isStale,
    startMutation,
    refetch,
    pagesField,
    app,
    seen,
    Feed,
    List,
    start,
  } = suite;
  it('the first page suspends; loadMore appends without a fallback and dedupes', async () => {
    const server = createServer();
    server.delay = () => 20;
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('Loading'));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    const before = suite.fallbacks;
    server.requests.length = 0;
    server.delay = () => 20;
    const feed = seen.feed!;
    const first = feed.loadMore();
    const second = feed.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    await Promise.all([first, second]);
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    expect(server.requests.map((request) => request.variables)).toEqual([{ first: 2, after: 't2' }]);
    expect(suite.fallbacks).toBe(before);
    view.unmount();
  });

  it('a failed page sets error, keeps the pages, and loadMore retries', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.fail = 1;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
    expect(seen.feed!.error?.message).toContain('The server is down');
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    expect(seen.feed!.error).toBeUndefined();
    view.unmount();
  });

  it('hasMore turns false on the last page, and loadMore then does nothing', async () => {
    const server = createServer(5);
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5'));
    expect(seen.feed!.hasMore).toBe(false);
    const requests = server.requests.length;
    await seen.feed!.loadMore();
    expect(server.requests.length).toBe(requests);
    view.unmount();
  });

  it('starts over from the first page when another variable changes, ignoring late results', async () => {
    const server = createServer();
    const client = start(server, h(Feed, { prefix: 't' }));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = (_number, variables) => (variables.after ? 60 : 5);
    const late = seen.feed!.loadMore();
    await sleep(5);
    view.render(app(client, h(Feed, { prefix: 't1' })));
    await until(() => expect(view.text()).toBe('t1'));
    await late;
    await sleep(80);
    expect(view.text()).toBe('t1');
    view.unmount();
  });

  it('keeps pages consistent when a mutation removes an item from the first of three pages', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    start(server, [h(Feed, { key: 'feed' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
    // Pages answer in a different order than they were asked.
    server.delay = (number) => [30, 5, 15][number % 3]!;
    seen.renders = [];
    await remove('t1');
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5,t6,t7'));
    for (const ids of seen.renders) expect(new Set(ids).size).toBe(ids.length);
    view.unmount();
  });

  // A root feed whose page one changes under a cache update (Graphcache): the later pages
  // are asked for again when its members changed, not when only a field of an item did.
  for (const change of ['a renamed item', 'an item removed by the cache'] as const) {
    it(`a root feed whose page one Graphcache updates with ${change} ${change === 'a renamed item' ? 'asks for no page' : 'asks for the later pages again'}`, async () => {
      const server = createServer();
      const client = server.client(
        graphcache({
          keys: { TodoConnection: () => null, TodoEdge: () => null, PageInfo: () => null },
          updates: {
            Mutation: {
              // The app's own update: the removed todo leaves every loaded page.
              removeTodo(_result, args, cache) {
                for (const field of cache
                  .inspectFields('Query')
                  .filter((candidate) => candidate.fieldName === pagesField)) {
                  const connection = cache.resolve('Query', field.fieldKey) as string;
                  const edges = (cache.resolve(connection, 'edges') as string[]).filter(
                    (edge) => cache.resolve(cache.resolve(edge, 'node') as string, 'id') !== args.id,
                  );
                  cache.link(connection, 'edges', edges);
                }
              },
            },
          },
        }),
      );
      let mutate!: () => Promise<unknown>;
      function Mutator() {
        const mutation = startMutation();
        mutate = () =>
          change === 'a renamed item'
            ? mutation(renameMutation, 'renameTodo', { id: 't1', text: 'renamed' })
            : mutation(removeMutation, 'removeTodo', { id: 't1' });
        return null;
      }
      view.render(app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })]));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      await seen.feed!.loadMore();
      await seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
      const requests = server.requests.length;
      await mutate();
      const expected = change === 'a renamed item' ? 'renamed,t2,t3,t4,t5,t6 +' : 't2,t3,t4,t5,t6 +';
      await until(() => expect(view.text()).toBe(expected));
      await sleep(40);
      expect(view.text()).toBe(expected);
      const sent = server.requests
        .slice(requests)
        .map(({ operation, variables }) => `${operation}${variables.after ? `(${variables.after as string})` : ''}`);
      if (change === 'a renamed item') expect(sent).toEqual(['RenameMutation']);
      else expect(sent).toEqual(['RemoveMutation', 'Feed_feedPagesQuery(t2)', 'Feed_feedPagesQuery(t4)']);
    });
  }

  // Only page one's new members make the pages after it older (see `moved` in pages.ts):
  // a later page whose members a cache update changed, with the same next parameter, leads
  // to the same pages, and nothing is asked for again.
  it('a root feed whose page two Graphcache updates with an item removed by the cache asks for no page', async () => {
    const server = createServer();
    const client = server.client(
      graphcache({
        keys: { TodoConnection: () => null, TodoEdge: () => null, PageInfo: () => null },
        updates: {
          Mutation: {
            // The app's own update: the removed todo leaves every loaded page (its pageInfo stays).
            removeTodo(_result, args, cache) {
              for (const field of cache
                .inspectFields('Query')
                .filter((candidate) => candidate.fieldName === pagesField)) {
                const connection = cache.resolve('Query', field.fieldKey) as string;
                const edges = (cache.resolve(connection, 'edges') as string[]).filter(
                  (edge) => cache.resolve(cache.resolve(edge, 'node') as string, 'id') !== args.id,
                );
                cache.link(connection, 'edges', edges);
              }
            },
          },
        },
      }),
    );
    let mutate!: () => Promise<unknown>;
    function Mutator() {
      const mutation = startMutation();
      mutate = () => mutation(removeMutation, 'removeTodo', { id: 't3' });
      return null;
    }
    view.render(app(client, [h(Feed, { key: 'feed' }), h(Mutator, { key: 'mutator' })]));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4,t5,t6 +'));
    const requests = server.requests.length;
    await mutate();
    await until(() => expect(view.text()).toBe('t1,t2,t4,t5,t6 +'));
    await sleep(40);
    expect(view.text()).toBe('t1,t2,t4,t5,t6 +');
    expect(server.requests.slice(requests).map(({ operation }) => operation)).toEqual(['RemoveMutation']);
  });

  it('keeps offset pages consistent through a removal', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    start(server, [h(List, { key: 'list' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.delay = (number) => (number % 2 ? 30 : 5);
    seen.renders = [];
    await remove('t2');
    await until(() => expect(view.text()).toBe('t1,t3,t4,t5 +'));
    for (const ids of seen.renders) expect(new Set(ids).size).toBe(ids.length);
    view.unmount();
  });

  it('refetch(feed) reloads every page and swaps once they are all in', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    server.requests.length = 0;
    const held = gate();
    server.hold = (_number, variables) => (variables.after === 't2' ? held.promise : undefined);
    seen.renders = [];
    const done = refetch(seen.feed);
    // Page two is asked once page one is in, and held until the test has looked: the list
    // on screen stays as it was.
    await until(() => expect(server.requests.map((request) => request.variables.after)).toEqual([null, 't2']));
    await sleep(10);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    held.release();
    await done;
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
    expect(server.requests.map((request) => request.variables)).toEqual([
      { first: 2, after: null },
      { first: 2, after: 't2' },
    ]);
    for (const ids of seen.renders)
      expect(ids.every((id) => id.endsWith('!')) || ids.every((id) => !id.endsWith('!'))).toBe(true);
    server.fail = 1;
    await expect(refetch(seen.feed)).rejects.toMatchObject({ name: 'QueryError' });
    expect(view.text()).toBe('t1!,t2!,t3!,t4! +');
    view.unmount();
  });
  // A feed whose render commits while a mutation's result is on its way: urql subscribes to its
  // pages in an effect after the commit, and the result can land in between. urql's document
  // cache lets go of the pages as it asks them again; they are asked once, for the mutation,
  // whether the result lands as the feed commits or once its pages are subscribed.
  it("a feed that commits while a mutation's result is on its way asks its pages once for it, before urql subscribes or after", async () => {
    const effects = view.effects!;
    const feedName = (through === 'previous' ? mirror(feedQuery) : feedQuery).name;
    let rename!: () => Promise<unknown>;
    function Renamer() {
      const mutation = startMutation();
      rename = () => mutation(renameMutation, 'renameTodo', { id: 't1', text: 'renamed' });
      return null;
    }
    /** Lets the held result go as the feed commits (`window`), or once the effects ran. */
    function Gate({ window, release, order }: { window: boolean; release: () => void; order: string[] }) {
      effects.useLayoutEffect(() => {
        order.push('commit');
        if (window) release();
      }, []);
      effects.useEffect(() => {
        order.push('effects');
        if (!window) release();
      }, []);
      return null;
    }
    const run = async (window: boolean) => {
      const server = createServer();
      const client = server.client();
      const log = requestLog(client);
      // Page one in the cache: shown, then let go of (another page of the app).
      view.render(app(client, [h(Feed, { key: 'feed' }), h(Renamer, { key: 'renamer' })]));
      await until(() => expect(view.text()).toBe('t1,t2 +'));
      view.render(app(client, [h(Renamer, { key: 'renamer' })]));
      await until(() => expect(view.text()).toBe(''));
      const result = gate();
      const order: string[] = [];
      const sent = server.requests.length;
      server.hold = (number) => (number === sent + 1 ? result.promise : undefined);
      log.clear();
      const done = rename().then(() => void order.push('answered'));
      await until(() => expect(server.requests).toHaveLength(sent + 1));
      // The server answers 5 ms after a request arrives at the earliest: past that, the held answer goes as the gate lets it.
      await sleep(10);
      view.render(
        app(client, [
          h(Feed, { key: 'again' }),
          h(Gate, { key: 'gate', window, release: result.release, order }),
          h(Renamer, { key: 'renamer' }),
        ]),
      );
      await done;
      await until(() => expect(order).toContain('effects'));
      await until(() => expect(view.text()).toBe('renamed,t2 +'));
      await sleep(30);
      const outcome = {
        order,
        text: view.text(),
        asked: server.requests.slice(sent + 1).map((request) => request.operation),
        sent: log.sent.map((line) => line.replace(/ after \d+$/, '')),
      };
      log.stop();
      view.unmount();
      return outcome;
    };
    const early = await run(true);
    const late = await run(false);
    expect(early.order).toEqual(['commit', 'answered', 'effects']);
    expect(late.order).toEqual(['commit', 'effects', 'answered']);
    const { order: _early, ...inWindow } = early;
    const { order: _late, ...after } = late;
    expect(inWindow).toEqual(after);
    expect(after).toEqual({
      text: 'renamed,t2 +',
      asked: [feedName],
      sent: ['mutation renameTodo (call)', `page ${feedName} (mutation: renameTodo)`],
    });
  });

  // A refresh's pages settle only with answers to requests sent after the client's last
  // mutation event as of the refresh (see ledger.ts): a refresh on its way, a mutation that
  // settles, a refresh again, and the answers arrive oldest first. The screen ends on the
  // newest, and each awaited refetch(feed) resolves with the rows after the mutation.
  it('refetch(feed) after a mutation settles with answers to requests sent after it, the older answer arriving first', async () => {
    const server = createServer();
    server.asArrived = true;
    let rename!: () => Promise<unknown>;
    function Renamer() {
      const mutation = startMutation();
      rename = () => mutation(renameMutation, 'renameTodo', { id: 't1', text: 'renamed' });
      return null;
    }
    start(server, [h(Feed, { key: 'feed' }), h(Renamer, { key: 'renamer' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    const feed = seen.feed!;
    // Page one's requests wait for the test, in the order they arrive.
    const held: ReturnType<typeof gate>[] = [];
    server.hold = (_number, variables) => {
      if (variables.after !== null) return undefined;
      held.push(gate());
      return held.at(-1)!.promise;
    };
    // What page one's answers held when each refetch resolved (the screen renders after).
    const answered: string[] = [];
    const settled: string[] = [];
    const before = refetch(feed).then(() => settled.push(`before: ${answered.join(' ')}`));
    await until(() => expect(held).toHaveLength(1));
    // The server renames t1 after page one's request read the list: its answer is from before.
    await rename();
    const after = refetch(feed).then(() => settled.push(`after: ${answered.join(' ')}`));
    await until(() => expect(held).toHaveLength(2));
    answered.push('older');
    held[0]!.release();
    await sleep(30);
    expect(settled).toEqual([]);
    answered.push('newer');
    held[1]!.release();
    await Promise.all([before, after]);
    expect(settled.sort()).toEqual(['after: older newer', 'before: older newer']);
    await until(() => expect(view.text()).toBe('renamed,t2,t3,t4 +'));
    await sleep(30);
    expect(view.text()).toBe('renamed,t2,t3,t4 +');
    expect(held).toHaveLength(2);
  });

  it('coalesces overlapping refetches of every loaded page', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    const target = seen.feed!;
    server.requests.length = 0;
    server.delay = () => 40;
    const first = refetch(target);
    await quiet();
    const second = refetch(target);
    await Promise.all([first, second]);
    expect(server.requests.map(({ variables }) => variables.after)).toEqual([null, 't2']);
  });

  it('refetches an offset feed from scratch after a prefix insertion', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.todos.unshift({ id: 't0', text: 't0' });
    server.delay = (_number, vars) => (vars.offset === 0 ? 2 : 80);
    seen.renders = [];
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t0,t1,t2,t3 +'));
    expect(seen.renders.every((ids) => new Set(ids).size === ids.length)).toBe(true);
  });

  it('an offset feed shows a row once when the server adds one between its pages, and asks for its pages again', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.todos.unshift({ id: 't0', text: 't0' });
    server.requests.length = 0;
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t0,t1,t2,t3 +'));
    // Offsets 2-3 brought t2 again: shown once, where page one has it, until the pages are in again.
    expect([...new Set(seen.renders.map((ids) => ids.join(',')))].filter((ids) => ids !== 't1,t2')).toEqual([
      't1,t2,t3',
      't0,t1,t2,t3',
    ]);
    expect(server.requests.map(({ variables }) => variables.offset)).toEqual([2, 0, 2]);
  });

  it('an offset feed that asks for one more than it shows has the extra one in both pages, and asks for nothing again', async () => {
    const server = createServer();
    function Ahead() {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 3 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) => ((page as Todo[]).length > 2 ? (offset as number) + 2 : undefined),
      );
      seen.feed = feed as Pages<unknown>;
      // One more than shown: a next page exists only when the extra one came back.
      const ids = feed.pages.flatMap((page) => page.slice(0, 2)).map((todo) => todo.text);
      seen.renders.push(ids);
      return h('p', null, `${ids.join(',')}${feed.hasMore ? ' +' : ''}${isStale(feed) ? ' (stale)' : ''}`);
    }
    start(server, h(Ahead, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.requests.length = 0;
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    await sleep(50);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    expect(server.requests.map(({ variables }) => variables.offset)).toEqual([2]);
    expect(seen.renders.every((ids) => ids.join(',').startsWith('t1,t2'))).toBe(true);
  });

  it('a cursor feed shows a row once when it moved between its pages, and asks for its pages again', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    // t1 moves behind t2: the page after t2 starts with it.
    server.todos.splice(0, 2, server.todos[1]!, server.todos[0]!);
    server.requests.length = 0;
    seen.renders = [];
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t2,t1,t3,t4 +'));
    expect([...new Set(seen.renders.map((ids) => ids.join(',')))].filter((ids) => ids !== 't1,t2')).toEqual([
      't1,t2,t3',
      't2,t1,t3,t4',
    ]);
    expect(server.requests.map(({ variables }) => variables.after)).toEqual(['t2', null, 't1']);
  });

  it('handles the next cursor disappearing while loading more', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.delay = (_number, vars) => (vars.after === null ? 5 : 90);
    const more = seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + …'));
    server.todos.length = 1;
    await refetch(seen.feed);
    await more;
    await until(() => expect(view.text()).toBe('t1'));
  });

  it('retires old pages after they shrink to zero', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.todos.length = 0;
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe(''));
    expect(seen.feed!.pages).toHaveLength(1);
    expect(seen.feed!.hasMore).toBe(false);
  });

  it('keeps a failed later offset refetch from showing duplicate items', async () => {
    const server = createServer();
    start(server, h(List, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.todos.shift();
    server.requests.length = 0;
    server.delay = (_number, vars) => (vars.offset === 0 ? 5 : 80);
    seen.renders = [];
    const refreshed = refetch(seen.feed).then(
      () => undefined,
      (reason: CombinedError) => reason,
    );
    await until(() => expect(server.requests.some(({ variables }) => variables.offset === 2)).toBe(true));
    server.fail = 1;
    expect(await refreshed).toMatchObject({ name: 'QueryError' });
    await sleep(50);
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
    // The list on screen stays, all of it, and the next refetch brings the new one.
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
  });

  it('keeps the list when the cache refreshes a later page and it fails, sets error, and loadMore retries', async () => {
    const server = createServer();
    let remove!: (id: string) => Promise<unknown>;
    function Remover() {
      const mutation = startMutation();
      remove = (id) => mutation(removeMutation, 'removeTodo', { id });
      return null;
    }
    start(server, [h(List, { key: 'list' }), h(Remover, { key: 'remover' })]);
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.delay = (_number, variables) => (variables.offset === 0 ? 5 : 30);
    server.failIf = (variables) => variables.offset === 2;
    seen.renders = [];
    await remove('t1');
    await until(() => expect(seen.feed!.error?.message).toContain('The server is down'));
    await sleep(30);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    expect(seen.renders.filter((ids) => new Set(ids).size !== ids.length)).toEqual([]);
    server.failIf = () => false;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t2,t3,t4,t5 +'));
    expect(seen.feed!.error).toBeUndefined();
  });

  it('a refetch of pages with partial data rejects and keeps the list', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2,t3,t4 +'));
    server.revise('!');
    server.partialFailure = true;
    await expect(refetch(seen.feed)).rejects.toMatchObject({ name: 'QueryError' });
    await sleep(30);
    expect(view.text()).toBe('t1,t2,t3,t4 +');
    server.partialFailure = false;
    await refetch(seen.feed);
    await until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4! +'));
  });
}
