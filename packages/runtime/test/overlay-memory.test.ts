/**
 * Memory of a long-lived screen that inserts and removes with `refetch: false`: a row inserted, renamed and removed,
 * each answered, leaves the screen as it was, and the store lets go of what the three kept (the overlays, the alias of
 * the temporary key). The temporary keys the client sends as the server's are bounded (`serverKeys`).
 *
 * The rule is the store's, the same under either binding: React only. The document cache: Graphcache asks the list
 * again after each insert, which lets the overlays go by the answers.
 */
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { aliasCount, overlayCount } from '../src/optimistic.ts';
import { serverKeyCount } from '../src/list-overlays.ts';
import { mount } from './held-app.ts';
import { until } from './scenarios.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

describe('a row inserted, renamed and removed with refetch: false (document cache)', () => {
  it(
    'leaves no overlay and no alias after 1,002 mutations, the keys bounded, and asks nothing',
    async () => {
      const run = await mount('react', 'document cache', ['List']);
      try {
        await until(() => expect(run.shows('L'), run.trail()).toBe('one-,two-'));
        const before = run.api.requests.length;
        for (let round = 0; round < 334; round++) {
          const added = run.handles('List').add(`n${round}`) as Promise<{ id: string }>;
          await run.api.answer('addTodo');
          const { id } = await added;
          await until(() => expect(run.shows('L'), run.trail()).toBe(`S:n${round}-,one-,two-`));
          const renamed = run.handles('List').rename(id, `r${round}`);
          await run.api.answer('renameTodo');
          await renamed;
          const removed = run.handles('List').remove(id);
          await run.api.answer('removeTodo');
          await removed;
          await until(() => expect(run.shows('L'), run.trail()).toBe('one-,two-'));
        }
        expect(
          run.api.requests.slice(before).filter((request) => request.startsWith('Q:')),
          run.trail(),
        ).toEqual([]);
        await until(() => expect([overlayCount(run.client), aliasCount(run.client)]).toEqual([0, 0]));
        // The latest 256 temporary keys (a closure may hold one) are still sent as the server's; none before.
        expect(serverKeyCount(run.client)).toBe(256);
      } finally {
        run.close();
      }
    },
    compileLimit(17),
  );
});
