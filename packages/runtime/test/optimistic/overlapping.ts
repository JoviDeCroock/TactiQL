/**
 * Edits that overlap: renames and edits of one object answered in every order, an older refetch right
 * after mount, objects matched by a composite key, and a mutation answered with neither data nor errors.
 * What is shown at the end is the server's last word, and no overlay is left. Run by `suite.ts`.
 */
import { Client, CombinedError, cacheExchange } from '@urql/core';
import { describe, expect, it, vi } from 'vitest';
import { connect } from '../../src/client.ts';
import { normalizedCache as graphcache } from '../../src/graphcache.ts';
import { afterCacheExchange, type OperationArtifact } from '../../src/index.ts';
import { overlayCount } from '../../src/optimistic.ts';
import { requestLog } from '../../src/testing.ts';
import {
  createServer,
  gate,
  type Mutate,
  mutation,
  query,
  type Request,
  setDoneMutation,
  show,
  sleep,
  toggleMutation,
} from '../optimistic.ts';
import { until } from '../scenarios.ts';
import type { OptimisticSuite } from './suite.ts';

export function overlappingEdits(suite: OptimisticSuite): void {
  const { bindings, h, startQuery, startMutation, refetch, seen, Todos, Feed, Mutator, start, text, plain } = suite;
  for (const order of [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ]) {
    it(`converges after three renames, the second failing, answering in order ${order.join('')}`, async () => {
      const server = createServer();
      const names = ['one', 'two', 'three'];
      const gates = names.map(gate);
      server.fail = ({ operation, variables }) => operation === 'RenameMutation' && variables.text === 'two';
      server.hold = ({ operation, variables }) =>
        operation === 'RenameMutation' ? gates[names.indexOf(String(variables.text))]!.promise : undefined;
      const title = query('TitleQuery', 'query TitleQuery { todo(id: "t1") { __typename id text } }');
      const rename = mutation(
        'RenameMutation',
        'mutation RenameMutation($id: ID!, $text: String!) { rename(id: $id, text: $text) { __typename id text } }',
      );
      function Title() {
        return h('p', null, startQuery(title).todo!.text);
      }
      const client = start(server.client(), h(Title, { key: 'title' }), h(Mutator, { key: 'mutator' }));
      await until(() => expect(text()).toBe('todo 1'));
      const replies = names.map((value) =>
        seen
          .mutate(rename, 'rename', { id: 't1', text: value }, { optimistic: { id: 't1', text: value } })
          .catch((error: Error) => error),
      );
      try {
        await until(() =>
          expect(server.requests.filter(({ operation }) => operation === 'RenameMutation')).toHaveLength(3),
        );
        await until(() => expect(text()).toBe('three'));
        for (const index of order) {
          gates[index]!.release();
          const reply = await replies[index];
          if (index === 1) expect(reply).toBeInstanceOf(Error);
          else expect(reply).toMatchObject({ text: names[index] });
        }
        expect(server.todos[0]!.text).toBe('three');
        await until(() => expect(plain(client)).toBe(true));
        await until(() => expect(text()).toBe('three'));
      } finally {
        for (const { release } of gates) release();
        await Promise.all(replies);
      }
    });
  }

  // Right after the first render Preact's hook is not subscribed yet (it subscribes after
  // paint): the answers to the refetch and to the request the overlay asks for reach no
  // view, and the overlay still has to learn of them.
  it('lets a confirmed overlay go when an older refetch answers right after mount', async () => {
    const server = createServer();
    const older = gate();
    const first = server.todos[0]!;
    let held = false;
    server.hold = ({ operation }) => (held && operation === 'TodosQuery' ? older.promise : undefined);
    const client = start(server.client(), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toContain('t1:o'));
    const requests = server.requests.length;
    first.done = true;
    held = true;
    const refetched = refetch(seen.query);
    await until(() => expect(server.requests).toHaveLength(requests + 1));
    try {
      await seen.mutate(
        setDoneMutation,
        'setDone',
        { id: 't1', done: false },
        { optimistic: { id: 't1', done: false } },
      );
      expect(text()).toContain('t1:o');
      seen.texts = [];
      held = false;
      older.release();
      await refetched;
      await until(() => expect(plain(client)).toBe(true), 800);
      expect(seen.texts.filter((value) => value.includes('t1:x'))).toEqual([]);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
    } finally {
      older.release();
      await refetched.catch(() => undefined);
    }
  });

  // Two mutations of one field at the same time: their results say what the server held
  // after each, not in which order it ran them. Graphcache shows the one that answered
  // last and refetches nothing; what stays on screen must be the server's final value.
  for (const exchange of ['document cache', 'Graphcache'] as const) {
    for (const ran of ['in order', 'reversed'] as const) {
      for (const answered of ['in order', 'reversed'] as const) {
        it(`shows the server's value after two overlapping edits with ${exchange}, run ${ran}, answered ${answered}`, async () => {
          const server = createServer();
          const values = [true, false];
          const arrivals = values.map(gate);
          const answers = values.map(gate);
          const which = (request: Request) =>
            request.operation === 'SetDoneMutation' ? values.indexOf(request.variables.done as boolean) : -1;
          server.arrive = (request) => arrivals[which(request)]?.promise;
          server.hold = (request) => answers[which(request)]?.promise;
          const client = start(
            server.client(exchange === 'Graphcache' ? graphcache() : cacheExchange),
            h(Todos, { key: 'todos' }),
            h(Feed, { key: 'feed' }),
            h(Mutator, { key: 'mutator' }),
          );
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ot1:o t2:o'));
          const replies = values.map((done) =>
            seen.mutate(setDoneMutation, 'setDone', { id: 't1', done }, { optimistic: { id: 't1', done } }),
          );
          const order = (sequence: typeof ran) => (sequence === 'in order' ? [0, 1] : [1, 0]);
          try {
            for (const index of order(ran)) {
              arrivals[index]!.release();
              await until(() => expect(server.ran).toHaveLength(index === order(ran)[0] ? 1 : 2));
            }
            for (const index of order(answered)) {
              answers[index]!.release();
              await replies[index];
            }
            const final = server.todos[0]!.done ? 'x' : 'o';
            await until(() => expect(plain(client)).toBe(true));
            await until(() => expect(text()).toBe(`t1:${final} t2:o t3:o t4:o t5:ot1:${final} t2:o`));
            await sleep(30);
            expect(text()).toBe(`t1:${final} t2:o t3:o t4:o t5:ot1:${final} t2:o`);
          } finally {
            for (const { release } of [...arrivals, ...answers]) release();
            await Promise.allSettled(replies);
          }
        });
      }
    }
  }

  // The same with the answer of the query asked again held: the first result does not ask it
  // while the other edit runs (a request before the second answers settles nothing); once both
  // answered, it is asked once, and the overlay goes when that answers.
  it("asks two overlapping edits' query once, after both answered, and lets their overlay go when it answers, on Graphcache", async () => {
    const server = createServer();
    const values = [true, false];
    const answers = values.map(gate);
    const reasks = [gate(), gate()];
    let asked = 0;
    let mutating = false;
    const which = (request: Request) =>
      request.operation === 'SetDoneMutation' ? values.indexOf(request.variables.done as boolean) : -1;
    server.hold = (request) =>
      answers[which(request)]?.promise ??
      (mutating && request.operation === 'TodosQuery' ? reasks[asked++]?.promise : undefined);
    const client = start(
      server.client(graphcache(), afterCacheExchange()),
      h(Todos, { key: 'todos' }),
      h(Mutator, { key: 'mutator' }),
    );
    const log = requestLog(client);
    await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
    mutating = true;
    const todos = () => server.requests.filter((request) => request.operation === 'TodosQuery').length;
    const replies = values.map((done) =>
      seen.mutate(setDoneMutation, 'setDone', { id: 't1', done }, { optimistic: { id: 't1', done } }),
    );
    try {
      await until(() => expect(server.ran).toHaveLength(2));
      answers[0]!.release();
      await replies[0];
      // Nothing asked while the second edit runs.
      await sleep(30);
      expect(todos(), log.lines.join(' | ')).toBe(1);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
      answers[1]!.release();
      await replies[1];
      // Asked once, after both.
      await until(() => expect(todos()).toBe(2));
      await sleep(30);
      expect(todos(), log.lines.join(' | ')).toBe(2);
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
      reasks[0]!.release();
      await until(() => expect(plain(client), log.lines.join(' | ')).toBe(true));
      expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
    } finally {
      for (const { release } of [...answers, ...reasks]) release();
      await Promise.allSettled(replies);
    }
  });

  it('matches objects by every part of a composite key, without coercing numbers and strings', async () => {
    const server = createServer();
    Object.assign(server.todos[0]!, { board: 'a', serial: 7 });
    Object.assign(server.todos[1]!, { board: 'b', serial: 7 });
    const invalid = gate();
    const valid = gate();
    server.fail = ({ operation }) => operation === 'WrongKeyMutation';
    server.hold = ({ operation }) =>
      operation === 'WrongKeyMutation'
        ? invalid.promise
        : operation === 'CompositeMutation'
          ? valid.promise
          : undefined;
    const keyed = query('KeyedQuery', 'query KeyedQuery { todos(limit: 2) { __typename board serial id done } }');
    function Keyed() {
      return h('p', null, show(startQuery(keyed).todos));
    }
    const edit = (name: string): OperationArtifact => ({
      ...mutation(
        name,
        `mutation ${name}($id: ID!, $done: Boolean!) { setDone(id: $id, done: $done) { __typename board serial done } }`,
      ),
      optimistic: { keys: { Todo: ['board', 'serial'] } },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = start(server.client(), h(Keyed, { key: 'keyed' }), h(Mutator, { key: 'mutator' }));
    await until(() => expect(text()).toBe('t1:o t2:o'));
    const wrong = seen
      .mutate(
        edit('WrongKeyMutation'),
        'setDone',
        { id: 't1', done: false },
        { optimistic: { board: 'a', serial: '7', done: true } },
      )
      .catch((error: Error) => error);
    try {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('matched nothing on screen'));
      await sleep(20);
      expect(text()).toBe('t1:o t2:o');
    } finally {
      invalid.release();
      expect(await wrong).toBeInstanceOf(Error);
      warn.mockRestore();
    }
    const right = seen.mutate(
      edit('CompositeMutation'),
      'setDone',
      { id: 't1', done: true },
      { optimistic: { board: 'a', serial: 7, done: true } },
    );
    try {
      await until(() => expect(text()).toBe('t1:x t2:o'));
    } finally {
      valid.release();
      await right;
    }
    await until(() => expect(plain(client)).toBe(true));
    await until(() => expect(text()).toBe('t1:x t2:o'));
  });

  // A mutation answered with neither data nor errors (`{ "data": null }`) failed: its
  // optimistic value is taken back, then the call rejects with a CombinedError. Data with
  // the field null is an answer.
  describe('a mutation answered with neither data nor errors', () => {
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    const archiveMutation: OperationArtifact = {
      kind: 'mutation',
      name: 'ArchiveMutation',
      id: 'ArchiveMutation',
      document: 'mutation ArchiveMutation($id: ID!) { archive(id: $id) }',
      typenames: [],
      optimistic: { typed: { Todo: { keys: { Todo: ['id'] } } }, keys: {} },
    } as OperationArtifact;
    const setAllMutation = mutation(
      'SetAllMutation',
      'mutation SetAllMutation($done: Boolean!) { setAll(done: $done) { __typename id done } }',
    );
    const useAction = (
      bindings as unknown as {
        useAction(fn: () => Promise<unknown>): [() => Promise<unknown>, boolean, Error | undefined];
      }
    ).useAction;
    let act: (() => Promise<unknown>) | undefined;
    function Action({ run }: { run: (mutate: Mutate) => Promise<unknown> }) {
      const mutate = startMutation();
      const [action, pending, error] = useAction(() => run(mutate));
      act = action;
      return h('p', null, pending ? 'pending' : error ? `failed: ${error.constructor.name}` : 'idle');
    }

    const calls = {
      'an object (startMutation)': (mutate: Mutate) =>
        mutate(toggleMutation, 'toggleTodo', { id: 't1' }, { optimistic: { id: 't1', done: true }, refetch: false }),
      'a scalar with a typed patch (connect(client).mutation)': (_mutate: Mutate, client: Client) =>
        connect(client).mutation(archiveMutation, 'archive', { id: 't1' }, {
          optimistic: { __typename: 'Todo', id: 't1', done: true },
          refetch: false,
        } as never),
      'a list (startMutation)': (mutate: Mutate) =>
        mutate(setAllMutation, 'setAll', { done: true }, { refetch: false }),
    } as const;
    for (const [cacheName, exchange] of caches) {
      for (const [what, call] of Object.entries(calls)) {
        it(`${cacheName}: ${what} is taken back, then rejects with a CombinedError`, async () => {
          const server = createServer();
          const answer = gate();
          server.hold = ({ operation }) =>
            /Mutation$/.test(operation) && operation !== 'TodosQuery' ? answer.promise : undefined;
          server.empty = ({ operation }) => operation !== 'TodosQuery';
          const client = start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          const queries = server.requests.length;
          const settled = (call as (mutate: Mutate, client: Client) => Promise<unknown>)(seen.mutate, client).then(
            (value) => ({ value }),
            (error: unknown) => ({ error, overlays: overlayCount(client) }),
          );
          if (what !== 'a list (startMutation)') await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:o'));
          answer.release();
          const result = await settled;
          // Taken back when it rejects; the screen follows at its next render.
          expect(result).toMatchObject({ overlays: 0 });
          await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
          expect((result as { error: unknown }).error).toBeInstanceOf(CombinedError);
          expect((result as { error: Error }).error.message).toContain('neither data nor errors');
          await until(() => expect(server.requests.length).toBe(queries + 1));
          await sleep(30);
          // A failure changed nothing on the server: nothing is asked again.
          expect(server.requests.length).toBe(queries + 1);
          expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o');
        });
      }

      it(`${cacheName}: useAction reports it as the action's error, after the value is taken back`, async () => {
        const server = createServer();
        server.empty = ({ operation }) => operation === 'ToggleMutation';
        start(
          server.client(exchange()),
          h(Todos, { key: 'todos' }),
          h(Action, {
            key: 'action',
            run: (mutate: Mutate) =>
              mutate(
                toggleMutation,
                'toggleTodo',
                { id: 't1' },
                { optimistic: { id: 't1', done: true }, refetch: false },
              ),
          }),
        );
        await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:oidle'));
        void act!().catch(() => {});
        await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ofailed: CombinedError'));
      });

      it(`${cacheName}: a nullable object answered null is a success`, async () => {
        const server = createServer();
        const client = start(server.client(exchange()), h(Todos, { key: 'todos' }), h(Mutator, { key: 'mutator' }));
        await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:o'));
        expect(await seen.mutate(toggleMutation, 'toggleTodo', { id: 'none' }, { refetch: false })).toBeNull();
        expect(overlayCount(client)).toBe(0);
      });
    }
  });

  // Two edits of one object, answered in the other order than they were made: once both
  // have answered, what is shown is the server's last word and no overlay is left. With
  // a refetch it is what the refetch reads; with `refetch: false` nothing tells which order
  // the server ran them in, and the last edit's value stays (its result, over the cache,
  // while a view shows it): an earlier call's late answer does not show over it.
  describe('two overlapping edits of one object, answered in reverse', () => {
    const setDone: OperationArtifact = { ...setDoneMutation, entities: { Todo: { keys: ['id'], fields: ['done'] } } };
    const caches = [
      ['document cache', () => cacheExchange],
      ['Graphcache', () => graphcache()],
    ] as const;
    for (const [cacheName, exchange] of caches) {
      for (const [refetchName, refetchOption] of [
        ['refetch: false', false],
        ['the default refetch', undefined],
        ["refetch: ['Todo']", ['Todo']],
      ] as const) {
        for (const order of ['in the order they were made', 'in reverse'] as const) {
          it(`shows the server's last word, or the last edit's without a refetch (${cacheName}, ${refetchName}, the server runs them ${order})`, async () => {
            const server = createServer();
            const answers = [gate(), gate()];
            const second = gate();
            // The first edit (done) waits for the second (not done) to run when the server
            // runs them in reverse.
            server.arrive = ({ operation, variables }) => {
              if (operation !== 'SetDoneMutation' || order === 'in the order they were made') return undefined;
              if (variables.done) return second.promise;
              setTimeout(second.release, 0);
              return undefined;
            };
            server.hold = ({ operation, variables }) =>
              operation === 'SetDoneMutation' ? answers[variables.done ? 0 : 1]!.promise : undefined;
            // With afterCacheExchange(), as an app is told to: the overlay tells a request's answer from the cache
            // reading the query again (Graphcache, after the late answer of the first edit), which is no newer.
            const client = start(
              server.client(exchange(), afterCacheExchange()),
              h(Todos, { key: 'todos' }),
              h(Feed, { key: 'feed' }),
              h(Mutator, { key: 'mutator' }),
            );
            await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ot1:o t2:o'));
            const edit = (done: boolean) =>
              seen.mutate(
                setDone,
                'setDone',
                { id: 't1', done },
                { optimistic: { id: 't1', done }, ...(refetchOption === undefined ? {} : { refetch: refetchOption }) },
              );
            const replies = [edit(true)];
            await until(() => expect(text()).toBe('t1:x t2:o t3:o t4:o t5:ot1:x t2:o'));
            replies.push(edit(false));
            try {
              await until(() => expect(text()).toBe('t1:o t2:o t3:o t4:o t5:ot1:o t2:o'));
              await until(() => expect(server.ran).toHaveLength(2));
              answers[1]!.release();
              await replies[1];
              answers[0]!.release();
              await replies[0];
              const last = server.todos[0]!.done;
              expect(last).toBe(order === 'in reverse');
              // Without a refetch: the last edit's (not done), whichever answer arrived last.
              const shown = refetchOption === false ? false : last;
              const mark = shown ? 'x' : 'o';
              // With nothing refetched, the last edit's overlay shows its value while a view shows it: Graphcache has
              // the first edit's result (it answered last), and data from before that answer does not let it go.
              const overlays = refetchOption === false ? 1 : 0;
              const settled = { text: `t1:${mark} t2:o t3:o t4:o t5:ot1:${mark} t2:o`, overlays };
              await until(() => expect({ text: text(), overlays: overlayCount(client) }).toEqual(settled), 1000);
              await sleep(50);
              expect({ text: text(), overlays: overlayCount(client) }).toEqual(settled);
            } finally {
              for (const { release } of [...answers, second]) release();
              await Promise.allSettled(replies);
            }
          });
        }
      }
    }
  });

  // What a feed shows, kept pages included (`keepPrevious`, a refresh), is the server's
  // pages with the overlays pending now: one that is taken back leaves them too.
}
