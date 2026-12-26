/**
 * `pollInterval` on a feed: every loaded page is asked again on each tick and the list stays on screen,
 * never while `loadMore()` or a refresh runs, a failure in `feed.error`, and only while the feed is
 * shown. Run by `suite.ts`.
 */
import { expect } from 'vitest';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import type { Pages } from '../../src/index.ts';
import { requestLog } from '../../src/testing.ts';
import { createServer, gate, heldTimers, listQuery, type Todo, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function polling(suite: ScenariosSuite): void {
  const { view, h, it, startPages, app, seen } = suite;
  // `pollInterval` on a feed: every loaded page is asked for again on each tick, as after a
  // mutation, the list kept on screen meanwhile, each object once; never while `loadMore()`
  // or a refresh runs; a failure in `feed.error`, the next tick asking again; only while shown.
  for (const cacheName of ['document cache', 'Graphcache', 'without a cache'] as const) {
    const clientOf = (server: ReturnType<typeof createServer>) =>
      server.client(cacheName === 'Graphcache' ? graphcache() : cacheName === 'document cache');
    function Polled({ interval }: { interval: number }) {
      const feed = startPages<Todo[]>(
        listQuery,
        (offset = 0) => [{ offset, limit: 2 }, offset],
        (query) => (query as { todoList: Todo[] }).todoList,
        (page, offset) => ((page as Todo[]).length === 2 ? (offset as number) + 2 : undefined),
        { pollInterval: interval },
      );
      seen.feed = feed as Pages<unknown>;
      const text = feed.pages
        .flat()
        .map((todo) => todo.text)
        .join(',');
      seen.renders.push(text.split(','));
      return h('p', null, `${text}${feed.error ? ' !' : ''}`);
    }
    const offsets = (server: ReturnType<typeof createServer>, from: number) =>
      server.requests.slice(from).map(({ variables }) => variables.offset);

    it(`${cacheName}: pollInterval refreshes every loaded page, each object once, and stops when the feed is not shown`, async () => {
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        const client = clientOf(server);
        const log = requestLog(client);
        seen.renders = [];
        view.render(app(client, h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        await seen.feed!.loadMore();
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
        log.clear();
        server.revise('!');
        await ticks.until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4!'));
        // Every page a tick asks for, the first one too, is a refetch by the poll (not a mount).
        expect(
          log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.cause?.name]),
        ).toContainEqual(['refetch', 'poll']);
        expect(
          log.filter(
            (entry) => entry.outcome === 'network' && (entry.reason !== 'refetch' || entry.cause?.name !== 'poll'),
          ),
        ).toEqual([]);
        // A row ahead of the list: the pages the poll brings are one list, each object once.
        server.todos.unshift({ id: 't0', text: 't0!' });
        await ticks.until(() => expect(view.text()).toBe('t0!,t1!,t2!,t3!'));
        expect(seen.renders.filter((items) => new Set(items).size !== items.length)).toEqual([]);
        expect(
          log
            .filter((entry) => entry.reason === 'refetch')
            .every((entry) => (entry.cause as { name: string }).name === 'poll'),
        ).toBe(true);
        expect(log.some((entry) => entry.reason === 'refetch')).toBe(true);
        log.stop();
        // Not shown: its timer is gone once a poll that was on its way settled.
        await until(() => expect(ticks.pending()).toBe(1));
        view.unmount();
        expect(ticks.pending()).toBe(0);
      } finally {
        ticks.restore();
      }
    });

    it(`${cacheName}: pollInterval skips a tick while loadMore() runs, and a failed poll shows in feed.error until the next tick is in`, async () => {
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        seen.renders = [];
        view.render(app(clientOf(server), h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        // A slow second page: a tick while it loads sends nothing, and is set again.
        const second = gate();
        server.hold = (_number, variables) => (variables.offset === 2 ? second.promise : undefined);
        const before = server.requests.length;
        const more = seen.feed!.loadMore();
        await until(() => expect(offsets(server, before)).toEqual([2]));
        ticks.fire();
        expect(ticks.pending()).toBe(1);
        second.release();
        await more;
        await until(() => expect(view.text()).toBe('t1,t2,t3,t4'));
        expect(offsets(server, before)).toEqual([2]);
        // A failing poll: the list stays, with the error; the next one clears it.
        let failing = true;
        server.failIf = (variables) => failing && variables.offset === 0;
        await ticks.until(() => expect(view.text()).toBe('t1,t2,t3,t4 !'));
        server.revise('!');
        failing = false;
        await ticks.until(() => expect(view.text()).toBe('t1!,t2!,t3!,t4!'));
      } finally {
        ticks.restore();
      }
    });

    it(`${cacheName}: pollInterval waits while the page is hidden, and refreshes at once on becoming visible after an interval`, async () => {
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        view.render(app(clientOf(server), h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        const before = server.requests.length;
        // A tick while hidden sends nothing and sets no timer: becoming visible resumes the poll.
        ticks.fire();
        expect({ requests: server.requests.length - before, timers: ticks.pending() }).toEqual({
          requests: 0,
          timers: 0,
        });
        ticks.advance(interval);
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event('visibilitychange'));
        // An interval passed: the tick is due now, not after another interval.
        expect(ticks.pending()).toBe(0);
        await until(() => expect(server.requests.length).toBe(before + 1));
      } finally {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        ticks.restore();
      }
    });

    // `feed.error.during` names the poll; `feed.retry()` refreshes once now, and the poll's
    // own ticks go on at their pace (no second timer).
    it(`${cacheName}: a failed poll says so in feed.error.during, and feed.retry() refreshes once now without a second timer`, async () => {
      // The poll's ticks are the test's to fire: each is counted, not timed.
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        const client = clientOf(server);
        view.render(app(client, h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        expect(ticks.pending()).toBe(1);
        let failing = true;
        server.failIf = (variables) => failing && variables.offset === 0;
        const log = requestLog(client);
        // A tick while the first page still settles (its subscription after the render) is
        // skipped and set again, as the poll's rules say: the next is fired until one asks.
        const before = server.requests.length;
        await until(() => {
          if (server.requests.length === before && ticks.pending()) ticks.fire();
          expect(view.text()).toBe('t1,t2 !');
        });
        expect(server.requests.length - before).toBe(1);
        expect(seen.feed!.error).toMatchObject({ name: 'FeedError', during: 'poll' });
        // The failed request, as the log names it: the poll's.
        expect(
          log.filter((entry) => entry.outcome === 'failed').map((entry) => [entry.reason, entry.cause?.name]),
        ).toEqual([['refetch', 'poll']]);
        await until(() => expect(ticks.pending()).toBe(1));
        failing = false;
        server.revise('!');
        log.clear();
        let requests = server.requests.length;
        await seen.feed!.retry();
        // The retry asked once, no tick fired, and the poll still waits on its one timer.
        expect({ requests: server.requests.length - requests, ticks: ticks.pending() }).toEqual({
          requests: 1,
          ticks: 1,
        });
        await until(() => expect(view.text()).toBe('t1!,t2!'));
        expect(seen.feed!.error).toBeUndefined();
        expect(
          log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.cause?.name]),
        ).toEqual([['refetch', 'retry']]);
        // One tick from here: one request, the poll's, and its one timer again after it.
        log.clear();
        requests = server.requests.length;
        ticks.fire();
        await until(() =>
          expect(
            log.filter((entry) => entry.outcome === 'network').map((entry) => [entry.reason, entry.cause?.name]),
          ).toEqual([['refetch', 'poll']]),
        );
        await until(() => expect(ticks.pending()).toBe(1));
        expect(server.requests.length - requests).toBe(1);
        log.stop();
        // Nothing failed: retry() does nothing.
        requests = server.requests.length;
        await seen.feed!.retry();
        expect({ requests: server.requests.length - requests, ticks: ticks.pending() }).toEqual({
          requests: 0,
          ticks: 1,
        });
        view.unmount();
        expect(ticks.pending()).toBe(0);
      } finally {
        ticks.restore();
      }
    });

    // A poll runs and `loadMore()` is called: the poll's page fails. The error names the
    // poll (the request that failed); `loadMore()` resolves with the list as it was; and
    // `retry()` does the refresh again, not the `loadMore()`.
    it(`${cacheName}: a poll that fails while loadMore() waits on it: feed.error names the poll, and retry() refreshes`, async () => {
      // The poll's ticks are the test's to fire: no tick comes between the failure and `retry()`.
      const interval = 60_000;
      const ticks = heldTimers(interval / 2);
      try {
        const server = createServer();
        const client = clientOf(server);
        view.render(app(client, h(Polled, { interval })));
        await until(() => expect(view.text()).toBe('t1,t2'));
        let failing = true;
        const answer = gate();
        server.hold = (_number, variables) => (variables.offset === 0 ? answer.promise : undefined);
        server.failIf = (variables) => failing && variables.offset === 0;
        // The poll's request is on its way (a tick while the first page still settles is skipped and set again).
        const before = server.requests.length;
        await until(() => {
          if (server.requests.length === before && ticks.pending()) ticks.fire();
          expect(server.requests.length).toBe(before + 1);
        });
        const log = requestLog(client);
        const more = seen.feed!.loadMore().then(() => 'resolved');
        answer.release();
        expect(await more).toBe('resolved');
        await until(() => expect(view.text()).toBe('t1,t2 !'));
        expect(seen.feed!.error?.during).toBe('poll');
        failing = false;
        server.hold = () => undefined;
        log.clear();
        await seen.feed!.retry();
        // The refresh again, from page one, of the pages the feed has: page two too when its
        // request went out before the poll failed (Preact sends it at once), never as a `page`.
        await until(() => expect(view.text(), log.lines.join('\n')).toMatch(/^t1,t2(,t3,t4)?$/));
        expect(seen.feed!.error).toBeUndefined();
        const retried = log.filter((entry) => entry.cause?.name === 'retry');
        expect(retried.map((entry) => entry.variables.offset)).toEqual([0]);
        expect(log.filter((entry) => entry.reason === 'page')).toEqual([]);
        log.stop();
        view.unmount();
      } finally {
        ticks.restore();
      }
    });
  }

  // `feed.error.during` and `feed.retry()` for a page `loadMore()` asked for, and for a page the cache asked again.
}
