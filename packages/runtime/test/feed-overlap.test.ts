/**
 * `refetch(feed)` and `loadMore()` overlapping, in every order, at every moment a component
 * can start them; React and Preact, urql's document cache and Graphcache. For each cell:
 * the requests sent, how both promises settle, and what is on screen at the end. A list
 * on screen is never a mix of pages from before and after the server changed, unless
 * `isStale(feed)` says it is the previous argument's.
 *
 * The feed reads `todoList(offset, limit: size)`, one page per `size` todos, three todos.
 * The first page's request takes 40 ms and the others 20 ms, so a later page's answer
 * arrives before the first page's when both are in flight: the order that can mix them.
 *
 * When the calls start:
 * - `handler`: from an event handler, once the first page is on screen and its
 *   subscription is open;
 * - `layout effect`: in a layout effect right after the first commit, before the feed's
 *   subscriptions open;
 * - `before the first result`: in a layout effect of the render that changed the argument
 *   (`keepPrevious` shows the previous list, stale), before the new first page is in.
 */
import { Window } from 'happy-dom';
import { cacheExchange as graphcache } from '@urql/exchange-graphcache';
import type { Client } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact, Pages } from '../src/index.ts';
import { createServer, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const preact = await import('preact');
const preactCompat = await import('preact/compat');
const preactHooks = await import('preact/hooks');

const feedQuery: OperationArtifact = {
  kind: 'query',
  name: 'OverlapFeedQuery',
  id: 'overlap-feed',
  document: 'query OverlapFeedQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

type Row = { text: string };
type Settled = 'resolved' | `rejected: ${string}` | 'pending';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

/** What a row does, given the feed on screen and a way to change the argument. */
interface Calls {
  feed: Pages<unknown>;
  refetch(): Promise<void>;
  /** Renders the list with the next argument (`size` one more). */
  change(): void;
  /** Runs `then` a little later, while what was started is still on its way. */
  later(then: () => void): void;
}

/** Each row: whether the server changes first, and the two calls it makes. */
const rows: [name: string, revise: boolean, run: (calls: Calls) => [Promise<void> | undefined, () => Promise<void> | undefined]][] = [
  ['refetch, then loadMore', true, (c) => {
    let second: Promise<void> | undefined;
    c.later(() => void (second = c.feed.loadMore()));
    return [c.refetch(), () => second];
  }],
  ['loadMore, then refetch', true, (c) => {
    let second: Promise<void> | undefined;
    c.later(() => void (second = c.refetch()));
    return [c.feed.loadMore(), () => second];
  }],
  ['refetch and loadMore in one tick', true, (c) => {
    const first = c.refetch();
    const second = c.feed.loadMore();
    return [first, () => second];
  }],
  ['refetch twice', true, (c) => {
    let second: Promise<void> | undefined;
    c.later(() => void (second = c.refetch()));
    return [c.refetch(), () => second];
  }],
  ['loadMore twice', false, (c) => {
    let second: Promise<void> | undefined;
    c.later(() => void (second = c.feed.loadMore()));
    return [c.feed.loadMore(), () => second];
  }],
  ['the argument changes during refetch', true, (c) => {
    c.later(() => c.change());
    return [c.refetch(), () => undefined];
  }],
  ['the argument changes during loadMore', false, (c) => {
    c.later(() => c.change());
    return [c.feed.loadMore(), () => undefined];
  }],
];

const timings = ['handler', 'layout effect', 'before the first result'] as const;

/**
 * Each cell's outcome, the same in both caches: the requests sent after the first page's
 * (`offset+limit`), and the list on screen at the end. Both promises resolve in every cell
 * (a call of a feed replaced by a new argument resolves when it is). A refetch's first page
 * always comes from a request sent for it: a page `loadMore()` asked for before it is
 * asked for again behind it. Before the first result of a new argument the list shown is
 * the previous one, stale, with `hasMore` false: `loadMore()` has nothing to load.
 */
const expected: Record<string, { sent: string[] | { react: string[]; preact: string[] }; screen: string }> = {
  'handler|refetch, then loadMore': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  'handler|loadMore, then refetch': { sent: ['1+1', '0+1', '1+1'], screen: 't1!,t2!' },
  'handler|refetch and loadMore in one tick': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  'handler|refetch twice': { sent: ['0+1'], screen: 't1!' },
  'handler|loadMore twice': { sent: ['1+1'], screen: 't1,t2' },
  'handler|the argument changes during refetch': { sent: ['0+1', '0+2'], screen: 't1!,t2!' },
  'handler|the argument changes during loadMore': { sent: ['1+1', '0+2'], screen: 't1,t2' },
  'layout effect|refetch, then loadMore': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  // Preact opens the feed's subscriptions after paint, when both calls were made: one pass.
  'layout effect|loadMore, then refetch': { sent: { react: ['1+1', '0+1', '1+1'], preact: ['0+1', '1+1'] }, screen: 't1!,t2!' },
  'layout effect|refetch and loadMore in one tick': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  'layout effect|refetch twice': { sent: ['0+1'], screen: 't1!' },
  'layout effect|loadMore twice': { sent: ['1+1'], screen: 't1,t2' },
  'layout effect|the argument changes during refetch': { sent: ['0+1', '0+2'], screen: 't1!,t2!' },
  'layout effect|the argument changes during loadMore': { sent: ['1+1', '0+2'], screen: 't1,t2' },
  'before the first result|refetch, then loadMore': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|loadMore, then refetch': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|refetch and loadMore in one tick': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|refetch twice': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|loadMore twice': { sent: ['0+2'], screen: 't1,t2' },
  'before the first result|the argument changes during refetch': { sent: ['0+2', '0+3'], screen: 't1!,t2!,t3!' },
  'before the first result|the argument changes during loadMore': { sent: ['0+2', '0+3'], screen: 't1,t2,t3' },
};

describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
  const useLayoutEffect = (framework === 'react' ? react.useLayoutEffect : preactHooks.useLayoutEffect) as (effect: () => void, deps: unknown[]) => void;

  describe.each([['document cache', (): true => true], ['Graphcache', () => graphcache()]] as const)('%s', (_cache, cache) => {
    describe.each(timings)('started %s', (timing) => {
      it.each(rows)('%s', async (name, revise, run) => {
        const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
        const server = createServer(3);
        server.delay = (_number, variables) => (variables.offset === 0 ? 40 : 20);
        const client = server.client(cache());
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
        clear.push(() => {
          if (root) root.unmount();
          else preact.render(null, container);
          container.remove();
        });

        /** Every list rendered: its text, and whether it was stale. */
        const seen: { text: string; stale: boolean }[] = [];
        let latest: Pages<unknown> | undefined;
        let first: Promise<void> | undefined;
        let second: (() => Promise<void> | undefined) | undefined;
        let size = 1;
        /** Whether the calls start in a layout effect of the render with this size, and did. */
        let startAt: number | undefined = timing === 'layout effect' ? 1 : undefined;

        const calls = (): Calls => ({
          feed: latest!,
          refetch: () => bindings.refetch(latest!),
          change: () => render(size + 1),
          later: (then) => void setTimeout(then, 5),
        });
        const start = () => {
          if (revise) server.revise('!');
          [first, second] = run(calls());
        };

        function List({ size }: { size: number }) {
          const feed = bindings.startPages(feedQuery, (offset = 0) => [{ offset, limit: size }, offset],
            (query: unknown) => (query as { todoList: Row[] }).todoList,
            (_page: unknown, offset: unknown) => ((offset as number) + size < 3 ? (offset as number) + size : null), { keepPrevious: true });
          latest = feed;
          const text = (feed.pages as Row[][]).flat().map((row) => row.text).join(',');
          seen.push({ text, stale: bindings.isStale(feed) });
          useLayoutEffect(() => {
            if (startAt !== size) return;
            startAt = undefined;
            start();
          }, [feed]);
          return jsx('p', null, text);
        }
        const render = (next: number) => {
          size = next;
          const tree = jsx(bindings.Provider, { value: client },
            jsx(bindings.QueryBoundary, { pending: jsx('p', null, 'Loading'), fallback: (error: Error) => jsx('p', null, `Error: ${error.message}`) },
              jsx(Suspense, { fallback: jsx('p', null, 'Loading') }, jsx(List, { size }))));
          if (root) root.render(tree);
          else preact.render(tree, container);
        };

        render(1);
        await until(() => expect(container.textContent).toBe('t1'));
        if (timing === 'handler') {
          // Preact runs effects after paint: the feed's subscriptions are open by then.
          await sleep(60);
          start();
        } else if (timing === 'before the first result') {
          startAt = 2;
          render(2);
        }
        await until(() => expect(first).toBeDefined());
        const settled = (promise: Promise<void> | undefined) => promise === undefined ? Promise.resolve(undefined) : Promise.race([
          promise.then((): Settled => 'resolved', (error: Error): Settled => `rejected: ${error.message}`),
          sleep(1000).then((): Settled => 'pending'),
        ]);
        await sleep(10);
        const outcome = await Promise.all([settled(first), settled(second!())]);
        await sleep(150);
        const sent = server.requests.slice(1).map(({ variables }) => `${String(variables.offset)}+${String(variables.limit)}`);
        const mixed = seen.filter(({ text, stale }) => !stale && text.includes('!') && text.split(',').some((item) => !item.endsWith('!')));
        const cell = expected[`${timing}|${name}`]!;
        expect({ sent, outcome, screen: container.textContent, mixed }).toEqual({
          sent: Array.isArray(cell.sent) ? cell.sent : cell.sent[framework],
          outcome: name.startsWith('the argument changes') ? ['resolved', undefined] : ['resolved', 'resolved'],
          screen: cell.screen,
          mixed: [],
        });
      });
    });
  });
});
