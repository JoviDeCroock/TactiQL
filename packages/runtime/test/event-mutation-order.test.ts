/**
 * A subscription's events and the mutations of this page, in every order. An event that came before a call is under
 * it, one after the answer over it. One that came while the mutation ran may be older than its answer (the server ran
 * the mutation after the event) or newer (it ran it first, and the answer was on its way): the client cannot tell.
 * Where the event and the answer say the same of a field, nothing is asked; where they differ, the event's value stays
 * and the list is asked once, and the server says which is last. A remove that succeeds takes the event's row with it;
 * a mutation that fails takes back only what it showed, and what the event said stays. Each event is also the
 * server's change, so once all settled the list on screen is the server's list (as a set: an insert stays at `at`
 * until the list is next asked).
 *
 * The table: event (insert, patch, remove) x mutation (optimistic, insert, remove, patch) x event before the call,
 * while it runs (before the server ran it), after the server ran it (before its answer came), after its answer x the
 * mutation answered or refused. The mutation names `t1` (the insert names a new row); the event names the mutation's
 * object (an insert event of `t1` is the server's row again with new text), or a new row `y1` for an insert event
 * beside an insert. An event of a row the server no longer has does not come. React (Preact: while it runs), urql's document cache
 * and Graphcache, `refetch: false` throughout: the list is asked only where the answer and the event differ (and
 * on Graphcache after an insert, as for any insert there).
 */
import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { CACHES, mount } from './held-app.ts';
import { scratch, type Framework } from './compiled-project.ts';
import { quiet, until } from './scenarios.ts';
import { requestLog } from '../src/testing.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const EVENTS = ['insert', 'patch', 'remove'] as const;
const MUTATIONS = ['optimistic', 'insert', 'remove', 'patch'] as const;
const WHEN = ['before the call', 'while it runs', 'after the server ran it', 'after the answer'] as const;
const OUTCOMES = ['ok', 'fail'] as const;
const cases = EVENTS.flatMap((event) =>
  MUTATIONS.flatMap((mutation) =>
    WHEN.flatMap((when) => OUTCOMES.map((outcome) => [event, mutation, when, outcome] as const)),
  ),
);

describe.each<Framework>(['react', 'preact'])('%s', (framework) => {
  describe.each(CACHES)('%s', (cache) => {
    // The order is kept by code both bindings share (every case that ever failed here failed on both): React runs the
    // table, Preact the moment an event and an answer can cross.
    it.each(framework === 'react' ? cases : cases.filter(([, , when]) => when === 'while it runs'))(
      'a %s event and a mutation (%s): event %s, mutation %s',
      async (event, mutation, when, outcome) => {
        const run = await mount(framework, cache, ['List', 'Live']);
        const log = requestLog(run.client);
        try {
          const list = run.handles('List');
          const api = run.api;
          const target = mutation === 'insert' && event === 'insert' ? 'y1' : 't1';
          const screen = () => run.shows('L')!.split(',').filter(Boolean).sort();
          const server = () =>
            api
              .todos()
              .filter((todo) => todo.tags.includes('a'))
              .map((todo) => `${todo.text}-`)
              .sort();
          const emit = async () => {
            if (event === 'insert') {
              if (target === 'y1') return void (await api.emit('todoAdded', api.put('y1', 'ev')));
              if (!api.row(target)) return;
              return void (await api.emit('todoAdded', api.rename(target, 'AGAIN')));
            }
            if (!api.row(target)) return;
            if (event === 'patch') return void (await api.emit('todoChanged', api.rename(target, 'OTHER')));
            api.drop(target);
            await api.emit('todoRemoved', target);
          };
          const call = () => {
            if (mutation === 'optimistic') return run.outcome(list.rename('t1', 'x'));
            if (mutation === 'patch') return run.outcome(list.renameQuiet('t1', 'x'));
            if (mutation === 'remove') return run.outcome(list.remove('t1'));
            return run.outcome(list.add('new'));
          };
          const name = mutation === 'insert' ? 'addTodo' : mutation === 'remove' ? 'removeTodo' : 'renameTodo';
          const settled = async () => {
            await quiet();
            await until(() => expect(screen(), run.trail()).toEqual(server()));
          };
          if (when === 'before the call') {
            await emit();
            await settled();
          }
          const called = call();
          if (when === 'while it runs') {
            await until(() => expect(api.held.length, run.trail()).toBe(1));
            await quiet();
            await emit();
          }
          await api.answer(name, outcome, when === 'after the server ran it' ? emit : undefined);
          const result = await called;
          if (outcome === 'fail') expect(result).toMatch(/^rejected /);
          await settled();
          if (when === 'after the answer') {
            await emit();
            await settled();
          }
          // Nothing is asked (refetch: false) but the list where the answer and an event that came while it ran differ on
          // `t1`'s text, and on Graphcache the lists an insert's row goes into (an insert's list is asked there).
          const differ =
            event !== 'remove' &&
            (mutation === 'optimistic' || mutation === 'patch') &&
            outcome === 'ok' &&
            (when === 'while it runs' || when === 'after the server ran it');
          const asked = differ
            ? ['Q:List_ScreenQuery']
            : cache === 'Graphcache' && mutation === 'insert' && outcome === 'ok'
              ? ['Q:List_ScreenQuery', 'Q:Live_ScreenQuery']
              : [];
          const queries = () =>
            api.requests
              .slice(api.requests.findIndex((request) => request.startsWith('M:')) + 1)
              .filter((request) => request.startsWith('Q:'))
              .sort();
          // The screen shows the server's list before the list is asked (the event's value stays meanwhile): what is
          // asked is waited for; that nothing more is, is checked once things are quiet.
          if (asked.length) await until(() => expect(queries(), run.trail()).toEqual(asked));
          await quiet();
          expect(queries(), run.trail()).toEqual(asked);
          // The request log says why: the mutation's answer, and the field the event said otherwise of.
          if (differ)
            expect(
              log
                .filter((entry) => entry.kind === 'query' && entry.reason === 'mutation' && entry.outcome === 'network')
                .map((entry) => entry.cause?.rule),
            ).toEqual(['an event said otherwise of Todo.text']);
        } finally {
          log.stop();
          run.close();
        }
      },
    );

    // The server writes the row as it receives the insert, and a read of the list brings it before the insert's answer,
    // while a rename of the row waits for that answer: the answer's row is the list's already, with every field the list
    // reads. The row shows once, and nothing says the answer lacks a field.
    it('an insert whose row a read of the list brought before its answer: the row once, no warning', async () => {
      const run = await mount(framework, cache, ['List']);
      try {
        const list = run.handles('List');
        const added = run.outcome(list.add('new'));
        await until(() => expect(run.shows('L'), run.trail()).toBe('new-,one-,two-'));
        const renamed = run.outcome(list.rename(await list.idOf(0), 'renamed'));
        await until(() => expect(run.shows('L'), run.trail()).toBe('renamed-,one-,two-'));
        const read = run.api.requests.length;
        await run.api.answer('addTodo', 'ok', async () => {
          void list.refetch();
          await until(() => expect(run.api.requests.slice(read), run.trail()).toContain('Q:List_ScreenQuery'));
          await quiet();
        });
        expect(await added).toMatch(/^ok /);
        await run.api.answer('renameTodo');
        expect(await renamed).toMatch(/^ok /);
        await until(() => expect(run.shows('L'), run.trail()).toBe('RENAMED!-,one-,two-'));
        expect(
          run.api.held.map((entry) => entry.vars),
          run.trail(),
        ).toEqual([
          { tag: 'a', text: 'new' },
          { id: 's1', text: 'renamed' },
        ]);
        expect(run.warnings.filter((warning) => /has no "/.test(warning))).toEqual([]);
        // The list was asked by the refetch, and tactiql asks nothing for the insert's answer, which has every field it reads.
        // Graphcache asks once itself: the refetch's answer, come while the mutation ran, waits in a layer of its own, so to
        // the cache no query holds the object the insert returns (its `it can hold Todo`).
        await quiet();
        expect(
          run.api.requests.slice(read).filter((request) => request.startsWith('Q:')),
          run.trail(),
        ).toEqual(cache === 'Graphcache' ? ['Q:List_ScreenQuery', 'Q:List_ScreenQuery'] : ['Q:List_ScreenQuery']);
      } finally {
        run.close();
      }
    });

    // `api.accept()` is the server's word as an event is: what it brings while a remove hides the row stays when the remove fails.
    it('keeps what api.accept() brought while a remove ran that failed', async () => {
      const run = await mount(framework, cache, ['List']);
      try {
        const removed = run.outcome(run.handles('List').remove('t1'));
        await until(() => expect(run.shows('L'), run.trail()).toBe('two-'));
        run.accept({ __typename: 'Todo', id: 't1', text: 'accepted' });
        await quiet();
        expect(run.shows('L'), run.trail()).toBe('two-');
        await run.api.answer('removeTodo', 'fail');
        expect(await removed).toMatch(/^rejected /);
        await until(() => expect(run.shows('L'), run.trail()).toBe('accepted-,two-'));
        expect(
          run.api.requests.filter((request) => request.startsWith('Q:')),
          run.trail(),
        ).toEqual(['Q:List_ScreenQuery']);
      } finally {
        run.close();
      }
    });
  });
});
