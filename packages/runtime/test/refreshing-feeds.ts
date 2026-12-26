/**
 * `isRefreshing(feed)`: a request of a page the feed shows on its way, asked again (a
 * mutation's ask, `refetch(feed)`), not a poll's. The page `loadMore()` asks for is
 * `feed.loading`, never `isRefreshing`. The scenarios run in React (`react-refreshing.test.ts`),
 * under urql's document cache and Graphcache; Preact (`preact-refreshing.test.ts`) runs those
 * where its binding is what is tested (see `ledger`; the other cases of a table run in React).
 */
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import type { Client } from '@urql/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { painted } from './preact-frames.ts';
import type { OperationArtifact, Pages } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { gate, watchdog } from './optimistic.ts';
import { createServer, until, type Bindings, type View } from './scenarios.ts';

type Mutate = (artifact: OperationArtifact, field: string, variables: object, options?: object) => Promise<unknown>;
type Row = { text: string };

const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'RefreshingFeedQuery',
  id: 'refreshing-feed',
  document:
    'query RefreshingFeedQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** Renames a todo: its result carries the todo by key with its text. */
const renameMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RenameMutation',
  id: 'rename',
  document:
    'mutation RenameMutation($id: ID!, $text: String!) { renameTodo(id: $id, text: $text) { __typename id text } }',
};

/** Removes a todo: its result names the type, and the document cache asks again for the queries that hold one. */
const removeMutation: OperationArtifact = {
  kind: 'mutation',
  name: 'RemoveMutation',
  id: 'remove',
  document: 'mutation RemoveMutation($id: ID!) { removeTodo(id: $id) { __typename id } }',
};

/** These scenarios never reset an error boundary: a view without `reset` runs them. */
export function refreshingFeedScenarios(view: Omit<View, 'reset'>, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startPages = bindings.startPages as (...args: unknown[]) => Pages<Row[]>;
  const startMutation = bindings.startMutation as () => Mutate;
  const isRefreshing = bindings.isRefreshing as (target: unknown) => boolean;
  const isStale = bindings.isStale as (target: unknown) => boolean;
  const seen = { mutate: undefined as unknown as Mutate, feed: undefined as Pages<Row[]> | undefined };
  const renders: boolean[] = [];

  /** Two todos a page; `[loading]`, `[stale]` and `[refreshing]` as the feed and the helpers say. */
  function List({ options }: { options?: object }) {
    const feed = startPages(
      feedQuery,
      (offset = 0) => [{ offset, limit: 2 }, offset],
      (query: unknown) => (query as { todoList: Row[] }).todoList,
      (page: Row[], offset = 0) => (page.length === 2 ? (offset as number) + 2 : null),
      options,
    );
    seen.feed = feed;
    const refreshing = isRefreshing(feed);
    renders.push(refreshing);
    const flags = `${feed.loading ? ' [loading]' : ''}${isStale(feed) ? ' [stale]' : ''}${refreshing ? ' [refreshing]' : ''}`;
    return h(
      'p',
      null,
      `list: ${feed.pages
        .flat()
        .map((row) => row.text)
        .join(',')}${flags};`,
    );
  }
  function Mutator() {
    seen.mutate = startMutation();
    return null;
  }

  let dog: ReturnType<typeof watchdog> | undefined;
  beforeEach(() => {
    dog = watchdog();
    renders.length = 0;
  });
  afterEach(() => {
    view.unmount();
    dog?.restore();
    expect(dog?.tripped, 'the event loop was starved by microtasks queued without end').toBe(false);
  });

  const start = (client: Client, options?: object) => {
    view.render(
      h(
        bindings.Provider,
        { value: client },
        h(Boundary, null, h(Suspense, { fallback: h('p', null, 'Loading') }, h(List, { options }), h(Mutator, null))),
      ),
    );
    return requestLog(client);
  };
  const shown = async (expected: string) => {
    await until(() => expect(view.text()).toBe(expected));
    await painted();
  };
  /**
   * Holds the answers of page requests while `held` is set (a mutation's goes through), and counts
   * those it held. The server looks after its delay: a request sent just before `held` was set is held too.
   */
  const holding = (server: ReturnType<typeof createServer>) => {
    const state = { held: undefined as ReturnType<typeof gate> | undefined, holds: 0 };
    server.hold = (_number, variables) =>
      'offset' in variables && state.held ? (state.holds++, state.held.promise) : undefined;
    return state;
  };
  const caches = [
    ['the document cache', true],
    ['Graphcache', graphcache()],
  ] as const;
  // Which page request counts as a refresh, by cache, is the ledger's (reasons.ts): the same code
  // under React's binding and Preact's. Those cases run once, with React. Preact runs the feed's
  // render as a refresh starts and ends (refetch(feed), loadMore(), a poll) under the document cache.
  const ledger = view.react ? it : (Object.assign(() => {}, { each: () => () => {} }) as unknown as typeof it);

  it.each(view.react ? caches : caches.slice(0, 1))(
    'is true while refetch(feed) asks its pages again, and loadMore() is feed.loading, never isRefreshing (%s)',
    async (_name, cache) => {
      const server = createServer(5);
      const hold = holding(server);
      start(server.client(cache === true ? true : graphcache()));
      await shown('list: t1,t2;');
      hold.held = gate();
      const more = seen.feed!.loadMore();
      await until(() => expect(view.text()).toBe('list: t1,t2 [loading];'));
      hold.held.release();
      await more;
      await shown('list: t1,t2,t3,t4;');
      expect(renders.filter(Boolean)).toEqual([]);
      hold.held = gate();
      server.todos[0]!.text = 'one';
      const again = bindings.refetch(seen.feed);
      await until(() => expect(view.text()).toBe('list: t1,t2,t3,t4 [refreshing];'));
      hold.held.release();
      await again;
      await until(() => expect(view.text()).toBe('list: one,t2,t3,t4;'));
    },
  );

  ledger('is true while a mutation asks the pages again by the type the result has (the document cache)', async () => {
    const server = createServer(5);
    const hold = holding(server);
    const log = start(server.client(true));
    await shown('list: t1,t2;');
    hold.held = gate();
    log.clear();
    const removed = seen.mutate(removeMutation, 'removeTodo', { id: 't1' });
    await until(() => expect(view.text()).toBe('list: t1,t2 [refreshing];'));
    expect(
      log.filter((entry) => entry.kind === 'page' || entry.kind === 'query').map((entry) => entry.reason),
    ).toContain('mutation');
    hold.held.release();
    await removed;
    await until(() => expect(view.text()).toBe('list: t2,t3;'));
    expect(renders.at(-1)).toBe(false);
  });

  ledger('is never true where Graphcache patches the pages and asks nothing', async () => {
    const server = createServer(5);
    start(server.client(graphcache()));
    await shown('list: t1,t2;');
    const before = server.requests.length;
    await seen.mutate(renameMutation, 'renameTodo', { id: 't1', text: 'one' });
    await until(() => expect(view.text()).toBe('list: one,t2;'));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(server.requests.slice(before).map((request) => request.operation)).toEqual(['RenameMutation']);
    expect(renders.filter(Boolean)).toEqual([]);
  });

  it.each(view.react ? caches : caches.slice(0, 1))(
    'is never true for a poll of the feed (%s)',
    async (_name, cache) => {
      const server = createServer(5);
      const hold = holding(server);
      start(server.client(cache === true ? true : graphcache()), { pollInterval: 30 });
      await shown('list: t1,t2;');
      hold.held = gate();
      server.todos[0]!.text = 'one';
      // A poll is held (one sent before the hold was set may be it: no other goes out while it is on its way).
      await until(() => expect(hold.holds).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 60));
      hold.held.release();
      await until(() => expect(view.text()).toBe('list: one,t2;'));
      expect(renders.filter(Boolean)).toEqual([]);
    },
  );
}
