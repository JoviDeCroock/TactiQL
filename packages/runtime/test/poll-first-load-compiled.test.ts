/**
 * `pollInterval` where the first load fails: the error boundary shows the failure in place of the call site, and a
 * `QueryBoundary` goes on polling for it. Its fallback stays until an answer is in, which the call site mounts with:
 * each tick is one request, and the retry sends none. One compiled project, run on React and Preact with each cache.
 */
import { rmSync } from 'node:fs';
import { cacheExchange, Client, fetchExchange } from '@urql/core';
import { buildSchema, graphql } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { afterCacheExchange } from '../src/index.ts';
import { heldTimers, quiet, until } from './scenarios.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
import { window } from './dom.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = `
type Query { status: Status! runs(limit: Int!, offset: Int!): [Run!]! plain: Status! }
type Status { id: ID! text: String! }
type Run { id: ID! name: String! }
`;

const files: Record<string, string> = {
  'index.tsx': `import { startPages, startQuery } from './graphql';
export function Query() {
  const { status } = startQuery({ pollInterval: 5000 });
  return <p>shows {status.text}</p>;
}
export function NetworkOnly() {
  const { status } = startQuery({ pollInterval: 5000, requestPolicy: 'network-only' });
  return <p>shows {status.text}</p>;
}
export function Feed() {
  const feed = startPages(
    (query, offset: number = 0) => query.runs({ limit: 2, offset }),
    (page, offset) => (page.length < 2 ? null : (offset ?? 0) + 2),
    { pollInterval: 5000 },
  );
  return <p>shows {feed.pages.flat().map((run) => run.name).join(',')}</p>;
}
export function Unpolled() {
  const { plain } = startQuery();
  return <p>shows {plain.text}</p>;
}
`,
};
const schema = buildSchema(sdl);
const CACHES = {
  'document cache': () => [cacheExchange],
  Graphcache: (exports: any) => [graphcache(exports.graphcache ?? {})],
  'no cache': () => [],
} as const;

describe.each<Framework>(['react', 'preact'])('polling after a first load that failed (%s)', (framework) => {
  /** `earlier`: a screen shown with its data before this one, on the same client. */
  async function mount(screen: string, cache: keyof typeof CACHES = 'document cache', earlier?: string) {
    const { exports } = await build('poll-first-load', framework, sdl, files, 'index.tsx');
    const requests: string[] = [];
    const server = { down: !earlier, count: 0 };
    const client = new Client({
      url: 'http://localhost/graphql',
      exchanges: [...CACHES[cache](exports), afterCacheExchange(), fetchExchange],
      preferGetMethod: false,
      fetch: (async (_url: unknown, init?: RequestInit) => {
        const { query, variables } = JSON.parse(String(init?.body));
        requests.push(/query\s+(\w+)/.exec(query)![1]!);
        await quiet(20);
        if (server.down) return new Response('down', { status: 503, statusText: 'Down' });
        const text = `answer ${++server.count}`;
        const rootValue = { status: { id: '1', text }, plain: { id: '2', text }, runs: [{ id: 'r1', name: text }] };
        const result = await graphql({ schema, source: query, variableValues: variables, rootValue });
        return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
      }) as never,
    });
    const view = await viewOf(framework, window as never);
    const { h, bindings } = view;
    const seen: string[] = [];
    const timers = heldTimers(4000);
    let retry!: () => void;
    const fallback = (error: Error, again: () => void) => {
      retry = again;
      seen.push('failed');
      return h('p', null, `failed ${error.name}`);
    };
    const Pending = () => (seen.push('pending'), h('p', null, 'pending'));
    const show = (name: string) =>
      view.render(
        h(
          bindings.Provider,
          { value: client },
          h(bindings.QueryBoundary, { pending: h(Pending), fallback }, h(exports[name])),
        ),
      );
    if (earlier) {
      show(earlier);
      await until(() => expect(view.text()).toMatch(/^shows/));
      Object.assign(server, { down: true, count: 0 });
      requests.length = 0;
    }
    show(screen);
    await until(() => expect(view.text()).toMatch(/^failed/));
    return {
      view,
      requests,
      server,
      seen,
      timers,
      retry: () => retry(),
      close: () => {
        view.unmount();
        timers.restore();
      },
    };
  }

  const cases = (Object.keys(CACHES) as (keyof typeof CACHES)[]).flatMap((cache) =>
    ['Query', 'NetworkOnly', 'Feed'].map((screen) => [screen, cache] as const),
  );
  it.each(cases)('%s with %s: asks on each tick, and shows the first answer', async (screen, cache) => {
    // A client's first query may hydrate and reads the cache first whatever its policy: `network-only` comes after another.
    const earlier = screen === 'NetworkOnly' ? 'Unpolled' : undefined;
    const { view, requests, server, seen, timers, close } = await mount(screen, cache, earlier);
    try {
      expect(requests).toHaveLength(1);
      await until(() => expect(timers.pending()).toBe(1));
      seen.length = 0;
      timers.fire();
      await until(() => expect(timers.pending()).toBe(1));
      expect(requests).toHaveLength(2);
      expect(view.text()).toMatch(/^failed/);
      server.down = false;
      timers.fire();
      await until(() => expect(view.text()).toBe('shows answer 1'));
      await quiet();
      // The answer of the poll is what it mounts with: nothing sent for the mount, no pending fallback before it.
      expect(requests).toHaveLength(3);
      expect(seen).not.toContain('pending');
      // Its own poll goes on, and the boundary's stopped.
      await until(() => expect(timers.pending()).toBe(1));
      timers.fire();
      await until(() => expect(view.text()).toBe('shows answer 2'));
      expect(requests).toHaveLength(4);
    } finally {
      close();
    }
  });

  it('stops with a retry, and starts again when that fails', async () => {
    const { view, requests, server, timers, retry, close } = await mount('Query');
    try {
      await until(() => expect(timers.pending()).toBe(1));
      retry();
      await until(() => expect(requests).toHaveLength(2));
      await until(() => expect(view.text()).toMatch(/^failed/));
      await until(() => expect(timers.pending()).toBe(1));
      server.down = false;
      retry();
      await until(() => expect(view.text()).toBe('shows answer 1'));
      await until(() => expect(timers.pending()).toBe(1));
      expect(requests).toHaveLength(3);
    } finally {
      close();
    }
  });

  it('stops when the boundary unmounts', async () => {
    const { view, requests, timers, close } = await mount('Query');
    try {
      await until(() => expect(timers.pending()).toBe(1));
      view.unmount();
      await until(() => expect(timers.pending()).toBe(0));
      expect(requests).toHaveLength(1);
    } finally {
      close();
    }
  });

  it('asks nothing for a query without an interval', async () => {
    const { requests, timers, close } = await mount('Unpolled');
    try {
      await quiet();
      expect(timers.pending()).toBe(0);
      expect(requests).toHaveLength(1);
    } finally {
      close();
    }
  });
});
