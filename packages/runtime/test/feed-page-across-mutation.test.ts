/**
 * A feed's next page whose request is on its way while an insert runs and answers: the network's answer is the page,
 * whatever a normalized cache does with it meanwhile (Graphcache hands it out with no data when a mutation's result
 * came after the request went). The feed never shows an error for it, and the pages it loaded stay. A server that
 * answers with neither data nor errors still fails the page. React and Preact, urql's document cache and Graphcache.
 */
import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { CACHES, mount } from './held-app.ts';
import { scratch, type Framework } from './compiled-project.ts';
import { quiet, until } from './scenarios.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.each<Framework>(['react', 'preact'])('%s', (framework) => {
  describe.each(CACHES)('%s', (cache) => {
    it.each([
      ['refetch: false', 'add'],
      ['the default refetch', 'addRefetch'],
    ])(
      'an insert (%s) that answers while the next page loads: the page shows, no error, the loaded rows stay',
      async (_, add) => {
        const run = await mount(framework, cache, ['Feed']);
        try {
          const feed = run.handles('Feed');
          await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2'));
          run.api.holdQueries(/feedPages/);
          const more = run.outcome(feed.loadMore());
          await until(() => expect(run.api.heldQueries.length, run.trail()).toBe(1));
          const added = run.outcome(feed[add]('new'));
          await until(() => expect(run.shows('F'), run.trail()).toBe('new,f1,f2'));
          await run.api.answer('addTodo');
          await until(() => expect(run.shows('F'), run.trail()).toBe('S:new,f1,f2'));
          expect(await added).toMatch(/^ok /);
          const before = run.api.sent.length;
          run.api.holdQueries(undefined);
          // Page two, then whatever the cache asked meanwhile (Graphcache asks page one again after a Todo it had not seen).
          while (run.api.heldQueries.some((entry) => !entry.answered)) {
            await run.api.answerQuery();
            expect(run.view.text(), run.trail()).not.toMatch(/error/);
            expect(run.shows('F'), run.trail()).toMatch(/^S:new,f1,f2/);
          }
          await until(() => expect(run.view.text(), run.trail()).toBe('F[S:new,f1,f2,f3]more'));
          expect(await more).toBe('ok undefined');
          await quiet();
          expect(run.view.text(), run.trail()).toBe('F[S:new,f1,f2,f3]more');
          // Page two's lost answer is asked again once, and page two once more where page one's answer changed its
          // members after that request went (the feed's order: a page asked before the page above it changed is older).
          // Page one at most once (the pages overlap on the document cache).
          const pages = run.api.sent.slice(before).map((request) => request.vars.offset);
          expect(pages.filter((offset) => offset === 2).length, run.trail()).toBeLessThanOrEqual(
            cache === 'Graphcache' ? 2 : 1,
          );
          expect(pages.filter((offset) => offset === 0).length, run.trail()).toBeLessThanOrEqual(1);
          expect(pages.length, run.trail()).toBeLessThanOrEqual(2);
        } finally {
          run.close();
        }
      },
    );

    it('a next page the server answers with neither data nor errors while an insert runs fails: asked again once at most, the loaded rows stay', async () => {
      const run = await mount(framework, cache, ['Feed']);
      try {
        const feed = run.handles('Feed');
        await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2'));
        run.api.holdQueries(/feedPages/);
        const more = run.outcome(feed.loadMore());
        await until(() => expect(run.api.heldQueries.length, run.trail()).toBe(1));
        const added = run.outcome(feed.add('new'));
        await run.api.answer('addTodo');
        expect(await added).toMatch(/^ok /);
        const before = run.api.sent.length;
        run.api.holdQueries(undefined);
        run.api.answerEmpty((vars) => vars.offset === 2);
        while (run.api.heldQueries.some((entry) => !entry.answered)) await run.api.answerQuery();
        await more;
        await until(() =>
          expect(run.view.text(), run.trail()).toMatch(/^F\[S:new,f1(,f2)?\]more error .*neither data nor errors/),
        );
        await quiet();
        // The document cache hands the answer out as it came; Graphcache's empty answer is asked again once.
        const again = run.api.sent.slice(before).filter((request) => request.vars.offset === 2).length;
        expect(again, run.trail()).toBeLessThanOrEqual(cache === 'Graphcache' ? 1 : 0);
      } finally {
        run.close();
      }
    });
  });
});

// The development warning of an insert the server put elsewhere than `at` names the feed's list as its pages have it.
// Its text is the runtime's, the same under either binding and cache: React and the document cache only.
describe('an end insert with refetch: false into a feed whose server puts the row first', () => {
  it('the warning names the list', async () => {
    const run = await mount('react', CACHES[0], ['Feed']);
    try {
      const feed = run.handles('Feed');
      await until(() => expect(run.shows('F'), run.trail()).toBe('f1,f2'));
      const added = run.outcome(feed.addEnd('new'));
      await run.api.answer('addTodo');
      expect(await added).toMatch(/^ok /);
      // The next page shifts page one's offsets: the feed asks it again, and the row is at its start.
      await feed.loadMore();
      await until(() =>
        expect(run.warnings.join('\n'), run.trail()).toMatch(
          /inserted Todo:\S+ at the end of Todo list feed with refetch: false, and the server's list has it at 0 of 2/,
        ),
      );
    } finally {
      run.close();
    }
  });
});
