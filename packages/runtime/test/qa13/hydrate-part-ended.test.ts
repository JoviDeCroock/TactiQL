/**
 * QA13: a page streamed by a server (`connect({ stream: true })`) whose part did not come (it
 * failed, or the upstream connection was cut), hydrated by a browser on each cache.
 * later.md, "On the server": "a failed part shows the same fallback after it, with no request
 * until `retry`"; "Graphcache: as above".
 */
import { cacheExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { afterCacheExchange } from '../../src/reasons.ts';
import { refetch } from '../../src/react.ts';
import { requestLog, resetHydration } from '../../src/testing.ts';
import { createDeferServer, gate } from '../incremental.ts';
import { until } from '../scenarios.ts';
import { untilSteady } from '../../../../vitest.shared.ts';

vi.mock('@tactiql/runtime/insert-html', () => import('../insert-html-mock.ts'));
const {
  TodoPage,
  apiOf,
  asServer,
  installDOM,
  newPage,
  tactiqlLines,
  pageState,
  reveal,
  runScripts,
  seen,
  streamRequest,
  under,
} = await import('./harness.ts');

afterEach(resetHydration);

const caches: [string, () => Exchange[]][] = [
  ['document cache', () => [cacheExchange]],
  ['Graphcache', () => [graphcache()]],
  ['Graphcache, afterCacheExchange()', () => [graphcache(), afterCacheExchange()]],
];
const DID_NOT_ARRIVE = /^first;viewer me;failed: .*the part TodoPage_Comments did not arrive/;
const ends = [
  ['the part failed', /^first;viewer me;failed: .*the comments of t1 failed/],
  ['the upstream stream was cut after the first flush', DID_NOT_ARRIVE],
  ['the upstream stream was cut in the read that brought its first payload', DID_NOT_ARRIVE],
] as const;

/** A `fetch` whose response body passes its first chunk (the first payload and its boundary), then ends when `cut` settles. */
const cutWhen =
  (fetch: typeof globalThis.fetch, cut: Promise<void>): typeof globalThis.fetch =>
  async (input, init) => {
    const response = await fetch(input, init);
    const reader = response.body!.getReader();
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const first = await reader.read();
        if (!first.done) controller.enqueue(first.value);
        await cut;
        controller.close();
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  };

describe.each(caches)('a streamed page whose part did not come, hydrated on %s', (_cache, exchanges) => {
  let React: typeof import('react');
  let ReactDOM: typeof import('react-dom/client');
  let leave: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    await installDOM();
    React = await import('react');
    ReactDOM = await import('react-dom/client');
  });
  /** Looks until `check` passes, letting React work between looks, then checks again after a quiet `ms` (untilSteady). */
  const steady = (check: () => void, ms = 50) =>
    untilSteady(check, {
      timeout: 5_000,
      turn: () => React.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 2)))),
      quiet: () => React.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms)))),
    });
  afterEach(async () => {
    pageState.ready = 'complete';
    await leave?.();
    leave = undefined;
  });

  /** The page as a server sent it, flush by flush (a server that does not stream: one flush, the complete result). */
  async function served(end: (typeof ends)[number][0]) {
    const upstream = createDeferServer();
    const cut = gate();
    let fetch = upstream.fetch;
    if (end.startsWith('the part failed')) upstream.failComments = () => true;
    else if (end.endsWith('after the first flush')) {
      upstream.hold = () => new Promise(() => {});
      fetch = cutWhen(upstream.fetch, cut.promise);
    } else upstream.cutAfter = () => 1;
    const flushes = await asServer(async () => {
      const { flushes, flushed, done } = streamRequest(
        under(apiOf(fetch, { stream: true }).client, createElement(TodoPage, { id: 't1' })),
      );
      if (end.endsWith('after the first flush')) {
        await flushed(1);
        expect(flushes[0]!.html).toContain('Loading comments…');
        cut.release();
      }
      await done;
      return flushes;
    });
    expect(upstream.requests).toHaveLength(1);
    return flushes;
  }

  async function hydrate(html: string) {
    const server = createDeferServer();
    const api = apiOf(server.fetch, { exchanges: exchanges() });
    const container = document.createElement('div');
    container.innerHTML = html;
    reveal(container);
    const errors: unknown[] = [];
    const caught: unknown[] = [];
    let root!: ReturnType<typeof ReactDOM.hydrateRoot>;
    await React.act(async () => {
      root = ReactDOM.hydrateRoot(
        container as unknown as Element,
        under(api.client, createElement(TodoPage, { id: 't1' })),
        { onRecoverableError: (error) => errors.push(error), onCaughtError: (error) => caught.push(error) },
      );
    });
    const log = requestLog(api.client);
    leave = async () => {
      log.stop();
      await React.act(async () => root.unmount());
    };
    return { server, api, container, errors, caught, log };
  }

  it.each(ends)(
    '%s, the page hydrated once the whole stream came: the fallback as in the HTML, no request, no hydration error, nothing said',
    async (end, shows) => {
      newPage();
      const flushes = await served(end);
      expect(flushes.map((flush) => flush.html).join('')).toContain('failed: ');
      for (const flush of flushes) runScripts(flush);
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { server, container, errors, caught } = await hydrate(flushes.map((flush) => flush.html).join(''));
        await steady(() =>
          expect({
            text: container.textContent,
            requests: server.requests.length,
            hydrationErrors: errors.length,
            // Nothing was thrown to the <Later>: the HTML's fallback stays as it is.
            caught,
            said: tactiqlLines(said),
          }).toEqual({ text: expect.stringMatching(shows), requests: 0, hydrationErrors: 0, caught: [], said: [] }),
        );
      } finally {
        said.mockRestore();
      }
    },
  );

  it.each(ends)(
    '%s, the page hydrated once the whole stream came: refetch() then sends one request and settles',
    async (end) => {
      newPage();
      const flushes = await served(end);
      for (const flush of flushes) runScripts(flush);
      const said = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { server, container } = await hydrate(flushes.map((flush) => flush.html).join(''));
        await React.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));
        const before = server.requests.length;
        let settled = 'waiting';
        await React.act(
          async () =>
            void refetch(seen.data!).then(
              () => (settled = 'resolved'),
              (error: Error) => (settled = `rejected: ${error.message}`),
            ),
        );
        await until(() =>
          expect({ settled, requests: server.requests.length - before }).toEqual({ settled: 'resolved', requests: 1 }),
        );
        await until(() => expect(container.textContent).toBe('first;viewer me;hello'));
      } finally {
        said.mockRestore();
      }
    },
  );

  it.each(ends)(
    '%s: each flush whose HTML holds the fallback has the ended result in a script ahead of it, and the server sends that result once',
    async (end) => {
      const flushes = await served(end);
      const sent = flushes.map((flush) => ({
        fallback: flush.html.includes('failed: '),
        // What each script says of the query: `more` (a first part), or `ended`.
        results: flush.scripts.map((script) => (script.includes('"hasNext":true') ? 'more' : 'ended')),
      }));
      const at = sent.findIndex((flush) => flush.fallback);
      expect({
        sent,
        endedBefore: sent.slice(0, at + 1).some((flush) => flush.results.includes('ended')),
        endedSent: sent.flatMap((flush) => flush.results).filter((result) => result === 'ended').length,
      }).toEqual({ sent, endedBefore: true, endedSent: 1 });
    },
  );

  it.each(ends.filter(([end]) => end === 'the part failed' || end.endsWith('after the first flush')))(
    '%s, the shell hydrated before the rest came: pending, then the fallback as in the HTML, no request, nothing said',
    async (end, shows) => {
      newPage();
      const [shell, ...rest] = await served(end);
      pageState.ready = 'loading';
      const said = vi.spyOn(console, 'error');
      try {
        runScripts(shell!);
        const { server, container, log } = await hydrate(shell!.html);
        expect({ text: container.textContent, requests: server.requests.length }).toEqual({
          text: 'first;viewer me;Loading comments…',
          requests: 0,
        });
        await React.act(async () => {
          for (const flush of rest) {
            runScripts(flush);
            container.insertAdjacentHTML('beforeend', flush.html);
          }
          reveal(container);
        });
        await steady(
          () =>
            expect({ text: container.textContent, requests: server.requests.length }).toEqual({
              text: expect.stringMatching(shows),
              requests: 0,
            }),
          20,
        );
        pageState.ready = 'complete';
        await React.act(async () => void window.dispatchEvent(new Event('load')));
        await steady(() => {
          expect({ text: container.textContent, requests: server.requests.length }).toEqual({
            text: expect.stringMatching(shows),
            requests: 0,
          });
          expect(tactiqlLines(said)).toEqual([]);
        }, 20);
        // retry asks the query once, and the part shows.
        await React.act(async () => seen.retry!());
        await steady(
          () =>
            expect({
              text: container.textContent,
              requests: server.requests.map((request) => request.operation),
              sent: log.sent,
            }).toEqual({
              text: 'first;viewer me;hello',
              requests: ['TodoPageQuery'],
              sent: ['query TodoPageQuery (refetch: retry)'],
            }),
          100,
        );
      } finally {
        said.mockRestore();
      }
    },
  );
});
