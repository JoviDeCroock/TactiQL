/**
 * A remove with `refetch: false` (or a subscription's remove event) from a feed paged by offsets: the server's rows
 * after the removed one move up by one, so the next page's offset would skip a row. `loadMore()` asks the loaded pages
 * from the first that lost a row again first, then the next page after them; nothing is asked at the delete itself. A
 * feed paged by cursors names its next page by an item, which the removal does not move: `loadMore()` asks the next
 * page only.
 *
 * The rule is pages.ts's, the same under either binding: React only. Both caches: Graphcache keeps its own copy of the
 * pages.
 */
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { CACHES, mount } from './held-app.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

/** The offsets of the feed's page requests since `from`. */
const offsets = (run: Awaited<ReturnType<typeof mount>>, from: number) =>
  run.api.sent
    .slice(from)
    .flatMap((request) =>
      request.name.includes('feedPages')
        ? [request.vars.offset ?? 0]
        : request.name.startsWith('Feed_')
          ? [request.name]
          : [],
    );

describe.each(CACHES)('a remove with refetch: false, then loadMore() (%s)', (cache) => {
  it('asks the page that lost the row again, then the next page: the row that moved up shows', async () => {
    const run = await mount('react', cache, ['Feed']);
    try {
      await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2'));
      const before = run.api.sent.length;
      const removed = run.handles('Feed').remove('f1');
      await until(() => expect(run.shows('F'), run.trail()).toBe('f2'));
      await run.api.answer('removeTodo');
      await removed;
      // Nothing is asked at the delete.
      expect(offsets(run, before), run.trail()).toEqual(['Feed_remove_removeTodoMutation']);
      const loading = run.api.sent.length;
      await run.handles('Feed').loadMore();
      await until(() => expect(run.shows('F'), run.trail()).toBe('f2,f3,f4,f5'));
      expect(offsets(run, loading), run.trail()).toEqual([0, 2]);
    } finally {
      run.close();
    }
  });

  it('asks the pages from the first that lost a row, not the ones before it', async () => {
    const run = await mount('react', cache, ['Feed']);
    try {
      await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2'));
      await run.handles('Feed').loadMore();
      await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2,f3,f4'));
      const removed = run.handles('Feed').remove('f3');
      await run.api.answer('removeTodo');
      await removed;
      await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2,f4'));
      const loading = run.api.sent.length;
      await run.handles('Feed').loadMore();
      await until(() => expect(run.view.text(), run.trail()).toContain('F[f1,f2,f4,f5]end'));
      expect(offsets(run, loading), run.trail()).toEqual([2, 4]);
    } finally {
      run.close();
    }
  });

  it("a subscription's remove event counts as a confirmed remove", async () => {
    const run = await mount('react', cache, ['Feed', 'Live']);
    try {
      await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2'));
      const before = run.api.sent.length;
      run.api.drop('f1');
      await run.api.emit('todoRemoved', 'f1');
      await until(() => expect(run.shows('F'), run.trail()).toBe('f2'));
      expect(offsets(run, before), run.trail()).toEqual([]);
      const loading = run.api.sent.length;
      await run.handles('Feed').loadMore();
      await until(() => expect(run.shows('F'), run.trail()).toBe('f2,f3,f4,f5'));
      expect(offsets(run, loading), run.trail()).toEqual([0, 2]);
    } finally {
      run.close();
    }
  });

  it('a feed paged by cursors asks the next page only', async () => {
    const run = await mount('react', cache, ['Cursor']);
    try {
      await until(() => expect(run.shows('C'), run.trail()).toBe('f1,f2'));
      const removed = run.handles('Cursor').remove('f1');
      await run.api.answer('removeTodo');
      await removed;
      await until(() => expect(run.shows('C'), run.trail()).toBe('f2'));
      const loading = run.api.sent.length;
      await run.handles('Cursor').loadMore();
      await until(() => expect(run.shows('C'), run.trail()).toBe('f2,f3,f4'));
      expect(
        run.api.sent.slice(loading).map((request) => request.vars.after),
        run.trail(),
      ).toEqual(['f2']);
    } finally {
      run.close();
    }
  });
});
