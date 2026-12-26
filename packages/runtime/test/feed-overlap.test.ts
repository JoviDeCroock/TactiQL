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
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { OperationArtifact, Pages, PreviousPages } from '../src/index.ts';
import { createServer, mirror, quiet, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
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
  document:
    'query OverlapFeedQuery($offset: Int!, $limit: Int!) { todoList(offset: $offset, limit: $limit) { __typename id text } }',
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
  /** Paints a frame: Preact runs its passive effects (the feed's subscriptions open). */
  paint(): void;
}

/** Each row: whether the server changes first, and the two calls it makes. */
const rows: [
  name: string,
  revise: boolean,
  run: (calls: Calls) => [Promise<void> | undefined, () => Promise<void> | undefined],
][] = [
  [
    'refetch, then loadMore',
    true,
    (c) => {
      let second: Promise<void> | undefined;
      c.later(() => void (second = c.feed.loadMore()));
      return [c.refetch(), () => second];
    },
  ],
  [
    'loadMore, then refetch',
    true,
    (c) => {
      let second: Promise<void> | undefined;
      c.later(() => void (second = c.refetch()));
      return [c.feed.loadMore(), () => second];
    },
  ],
  [
    'loadMore, then refetch, a frame painted between',
    true,
    (c) => {
      let second: Promise<void> | undefined;
      c.later(() => {
        c.paint();
        second = c.refetch();
      });
      return [c.feed.loadMore(), () => second];
    },
  ],
  [
    'refetch and loadMore in one tick',
    true,
    (c) => {
      const first = c.refetch();
      const second = c.feed.loadMore();
      return [first, () => second];
    },
  ],
  [
    'refetch twice',
    true,
    (c) => {
      let second: Promise<void> | undefined;
      c.later(() => void (second = c.refetch()));
      return [c.refetch(), () => second];
    },
  ],
  [
    'loadMore twice',
    false,
    (c) => {
      let second: Promise<void> | undefined;
      c.later(() => void (second = c.feed.loadMore()));
      return [c.feed.loadMore(), () => second];
    },
  ],
  [
    'the argument changes during refetch',
    true,
    (c) => {
      c.later(() => c.change());
      return [c.refetch(), () => undefined];
    },
  ],
  [
    'the argument changes during loadMore',
    false,
    (c) => {
      c.later(() => c.change());
      return [c.feed.loadMore(), () => undefined];
    },
  ],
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
const expected: Record<
  string,
  { sent: string[] | { react: string[]; preact: string[] }; or?: string[]; screen: string }
> = {
  'handler|refetch, then loadMore': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  'handler|loadMore, then refetch': { sent: ['1+1', '0+1', '1+1'], screen: 't1!,t2!' },
  'handler|loadMore, then refetch, a frame painted between': { sent: ['1+1', '0+1', '1+1'], screen: 't1!,t2!' },
  'handler|refetch and loadMore in one tick': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  'handler|refetch twice': { sent: ['0+1'], screen: 't1!' },
  'handler|loadMore twice': { sent: ['1+1'], screen: 't1,t2' },
  'handler|the argument changes during refetch': { sent: ['0+1', '0+2'], screen: 't1!,t2!' },
  'handler|the argument changes during loadMore': { sent: ['1+1', '0+2'], screen: 't1,t2' },
  'layout effect|refetch, then loadMore': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  // Preact opens the feed's subscriptions after paint, here when both calls were made: one
  // pass. A paint before the refetch (see the test after this one) sends what React does.
  'layout effect|loadMore, then refetch': {
    sent: { react: ['1+1', '0+1', '1+1'], preact: ['0+1', '1+1'] },
    screen: 't1!,t2!',
  },
  'layout effect|loadMore, then refetch, a frame painted between': { sent: ['1+1', '0+1', '1+1'], screen: 't1!,t2!' },
  'layout effect|refetch and loadMore in one tick': { sent: ['0+1', '1+1'], screen: 't1!,t2!' },
  'layout effect|refetch twice': { sent: ['0+1'], screen: 't1!' },
  'layout effect|loadMore twice': { sent: ['1+1'], screen: 't1,t2' },
  'layout effect|the argument changes during refetch': { sent: ['0+1', '0+2'], screen: 't1!,t2!' },
  // Preact opens the feed's subscriptions after paint, on a timer of its own: when the
  // argument changes first, the page `loadMore()` asked for never goes out (a feed no
  // longer shown starts nothing); when the paint comes first, it went out before. Both
  // are right, and which comes first is Preact's timing, not the runtime's.
  'layout effect|the argument changes during loadMore': {
    sent: { react: ['1+1', '0+2'], preact: ['0+2'] },
    or: ['1+1', '0+2'],
    screen: 't1,t2',
  },
  'before the first result|refetch, then loadMore': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|loadMore, then refetch': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|loadMore, then refetch, a frame painted between': {
    sent: ['0+2', '0+2'],
    screen: 't1!,t2!',
  },
  'before the first result|refetch and loadMore in one tick': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|refetch twice': { sent: ['0+2', '0+2'], screen: 't1!,t2!' },
  'before the first result|loadMore twice': { sent: ['0+2'], screen: 't1,t2' },
  'before the first result|the argument changes during refetch': { sent: ['0+2', '0+3'], screen: 't1!,t2!,t3!' },
  'before the first result|the argument changes during loadMore': { sent: ['0+2', '0+3'], screen: 't1,t2,t3' },
};

// Each cell twice: a forward feed, and its `{ previous }` twin over the mirrored list (see
// `mirror` in scenarios.ts), whose list read the other way is the forward one's: the same
// requests, outcomes and screen.
describe.each(['react', 'preact'] as const)('%s', (framework) => {
  const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
  const Suspense = framework === 'react' ? react.Suspense : preactCompat.Suspense;
  const useLayoutEffect = (framework === 'react' ? react.useLayoutEffect : preactHooks.useLayoutEffect) as (
    effect: () => void,
    deps: unknown[],
  ) => void;

  describe.each([
    ['document cache', (): true => true, 'next'],
    ['Graphcache', () => graphcache(), 'next'],
    ['document cache', (): true => true, 'previous'],
    ['Graphcache', () => graphcache(), 'previous'],
  ] as const)('%s, %s', (_cache, cache, direction) => {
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

        // Preact opens the feed's subscriptions in a passive effect, after paint: the test
        // paints, so the order is the same on any machine. Frames wait until the calls were
        // made (\`handler\`: until the first page is on screen), then run as before.
        const original = preact.options.requestAnimationFrame;
        const frames: (() => void)[] = [];
        let painting = framework === 'react';
        const paint = () => {
          if (painting) return;
          painting = true;
          preact.options.requestAnimationFrame = original;
          for (const frame of frames.splice(0)) frame();
        };
        if (!painting) preact.options.requestAnimationFrame = (callback) => void frames.push(callback as () => void);
        clear.push(() => paint());
        let waiting = 0;
        const calls = (): Calls => ({
          // A `{ previous }` feed's `loadPrevious()` is the forward feed's `loadMore()`.
          feed:
            direction === 'previous'
              ? { ...latest!, loadMore: (latest as unknown as PreviousPages<unknown>).loadPrevious }
              : latest!,
          refetch: () => bindings.refetch(latest!),
          change: () => render(size + 1),
          paint,
          later: (then) => {
            waiting++;
            setTimeout(() => {
              // A call that throws still paints: else the feed waits for a frame for good.
              try {
                then();
              } finally {
                if (--waiting === 0) paint();
              }
            }, 5);
          },
        });
        const start = () => {
          if (revise) server.revise('!');
          [first, second] = run(calls());
          if (!waiting) paint();
        };

        function List({ size }: { size: number }) {
          const next = (_page: unknown, offset: unknown) =>
            (offset as number) + size < 3 ? (offset as number) + size : null;
          const feed = bindings.startPages(
            direction === 'previous' ? mirror(feedQuery) : feedQuery,
            (offset = 0) => [{ offset, limit: size }, offset],
            (query: unknown) => (query as { todoList: Row[] }).todoList,
            direction === 'previous' ? { previous: next } : next,
            { keepPrevious: true },
          ) as Pages<unknown>;
          latest = feed;
          // A `{ previous }` feed's list read the other way: the forward one's.
          const rows = (feed.pages as Row[][]).flat();
          const text = (direction === 'previous' ? rows.reverse() : rows).map((row) => row.text).join(',');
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
          const tree = jsx(
            bindings.Provider,
            { value: client },
            jsx(
              bindings.QueryBoundary,
              {
                pending: jsx('p', null, 'Loading'),
                fallback: (error: Error) => jsx('p', null, `Error: ${error.message}`),
              },
              jsx(Suspense, { fallback: jsx('p', null, 'Loading') }, jsx(List, { size })),
            ),
          );
          if (root) root.render(tree);
          else preact.render(tree, container);
        };

        render(1);
        await until(() => expect(container.textContent).toBe('t1'));
        if (timing === 'handler') {
          // React runs passive effects a task or so after the commit: the feed's
          // subscriptions are open by then. Preact runs them at the paint.
          if (framework === 'react') await sleep(60);
          paint();
          start();
        } else if (timing === 'before the first result') {
          startAt = 2;
          render(2);
        }
        await until(() => expect(first).toBeDefined());
        const settled = (promise: Promise<void> | undefined) =>
          promise === undefined
            ? Promise.resolve(undefined)
            : promise.then(
                (): Settled => 'resolved',
                (error: Error): Settled => `rejected: ${error.message}`,
              );
        await sleep(10);
        const outcome = await Promise.all([settled(first), settled(second!())]);
        const cell = expected[`${timing}|${name}`]!;
        // The last answer shows once its render commits (late under load, after React's
        // Suspense throttle): wait for it, then for nothing more to be sent. A screen that never
        // comes is reported below, with the rest.
        await until(() => expect(container.textContent).toBe(cell.screen)).catch(() => undefined);
        await quiet();
        const requested = server.requests
          .slice(1)
          .map(({ variables }) => `${String(variables.offset)}+${String(variables.limit)}`);
        const want = Array.isArray(cell.sent) ? cell.sent : cell.sent[framework];
        // A cell whose order is the framework's own timing names the other outcome it allows.
        const sent = cell.or && JSON.stringify(requested) === JSON.stringify(cell.or) ? want : requested;
        const mixed = seen.filter(
          ({ text, stale }) => !stale && text.includes('!') && text.split(',').some((item) => !item.endsWith('!')),
        );
        expect({ sent, outcome, screen: container.textContent, mixed }).toEqual({
          sent: want,
          outcome: name.startsWith('the argument changes') ? ['resolved', undefined] : ['resolved', 'resolved'],
          screen: cell.screen,
          mixed: [],
        });
      });
    });
  });
});

/**
 * A feed its call site no longer shows starts nothing: Preact runs the cleanup of the
 * replaced feed's passive effect after paint, and a refresh of it running meanwhile must
 * not ask for a page of the arguments no longer shown when that page's answer comes in.
 */
describe.each(['react', 'preact'] as const)('%s: a feed replaced by new arguments', (framework) => {
  it.each([
    ['document cache', () => cacheExchange],
    ['Graphcache', () => graphcache()],
  ] as const)('asks for nothing of the arguments no longer shown while its refresh runs (%s)', async (_name, cache) => {
    const bindings = framework === 'react' ? await import('../src/react.ts') : await import('../src/preact.ts');
    const jsx = (framework === 'react' ? react.createElement : preact.h) as (...args: any[]) => any;
    const useLayoutEffect = (framework === 'react' ? react.useLayoutEffect : preactHooks.useLayoutEffect) as (
      effect: () => void,
      deps: unknown[],
    ) => void;
    const artifact: OperationArtifact = {
      kind: 'query',
      name: 'ReplacedFeedPagesQuery',
      id: 'replaced-feed-pages',
      document: 'query ReplacedFeedPagesQuery($limit: Int!) { todos(limit: $limit) { __typename id } }',
      typenames: ['Todo'],
    };
    const limits: number[] = [];
    let releaseOld!: () => void;
    const old = new Promise<void>((resolve) => (releaseOld = resolve));
    let releaseNew!: () => void;
    const fresh = new Promise<void>((resolve) => (releaseNew = resolve));
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [cache(), fetchExchange],
      preferGetMethod: false,
      fetch: async (_url, init) => {
        const {
          variables: { limit },
        } = JSON.parse(String(init?.body)) as { variables: { limit: number } };
        limits.push(limit);
        if (limit === 2) await old;
        if (limit === 3) await fresh;
        return Response.json({
          data: { todos: Array.from({ length: limit }, (_, index) => ({ __typename: 'Todo', id: String(index + 1) })) },
        });
      },
    });
    type Row = { id: string };
    let refresh: Promise<void> | undefined;
    function List({ limit }: { limit: number }) {
      const feed = bindings.startPages(
        artifact,
        (param: unknown) => [{ limit }, param],
        (data: unknown) => (data as { todos: Row[] }).todos,
        () => null,
        { keepPrevious: true },
      );
      useLayoutEffect(() => {
        if (limit === 2 && !refresh && bindings.isStale(feed)) refresh = bindings.refetch(feed);
      }, [limit, feed]);
      return jsx(
        'p',
        null,
        (feed.pages as Row[][])
          .flat()
          .map((row) => row.id)
          .join(','),
      );
    }
    const container = document.createElement('div');
    const root = framework === 'react' ? reactDOM.createRoot(container) : undefined;
    const show = (limit: number) => {
      const tree = jsx(
        bindings.Provider,
        { value: client },
        jsx(bindings.QueryBoundary, { pending: 'loading', fallback: 'failed' }, jsx(List, { limit })),
      );
      if (root) react.act(() => root.render(tree));
      else preact.render(tree, container);
    };
    // Preact: passive effects wait for a frame this test paints, so they stay queued.
    const original = preact.options.requestAnimationFrame;
    const frames: FrameRequestCallback[] = [];
    if (framework === 'preact') preact.options.requestAnimationFrame = (callback) => frames.push(callback);
    const paint = () => {
      for (const frame of frames.splice(0)) frame(Date.now());
    };
    try {
      show(1);
      await until(() => expect(container.textContent).toBe('1'));
      paint();
      show(2);
      await until(() => expect(limits).toEqual([1, 2]));
      paint();
      show(3);
      await until(() => expect(limits).toEqual([1, 2, 3]));
      // The answer for the arguments no longer shown arrives before the old feed is cleaned up.
      releaseOld();
      await sleep(30);
      expect(limits).toEqual([1, 2, 3]);
      paint();
      releaseNew();
      await until(() => expect(container.textContent).toBe('1,2,3'));
      await refresh;
      expect(limits).toEqual([1, 2, 3]);
    } finally {
      releaseOld();
      releaseNew();
      if (root) react.act(() => root.unmount());
      else preact.render(null, container);
      paint();
      preact.options.requestAnimationFrame = original;
    }
  });
});
