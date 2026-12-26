/**
 * Two overlapping edits of one field answered in reverse (the trial's close and reopen of an
 * issue): what the page shows at each moment, rendered by the compiled app, React and Preact, on
 * urql's document cache and on Graphcache, counting every request.
 *
 * Close is called, then reopen while close runs; reopen's answer comes first, close's after it.
 * While the edits of `state` overlap, the page shows the last edit's value (OPEN): the optimistic
 * one, then reopen's result. Close's late answer does not show for the field reopen wrote: the
 * server may have run them in either order, and its answer says only what it held after close.
 * The request that settles the contest (the query asked again after both) shows the server's
 * word: OPEN where the server ran them as called, CLOSED where it ran them as they answered.
 * Answered in order, reopen's answer is the last word, as if they had not overlapped, and
 * nothing is asked. Every value the page shows is in `seen`, so a flash of CLOSED between two
 * OPENs fails.
 *
 * Three edits, close, reopen and merge, all running at once, reopen failing first: it is taken
 * back, and the page keeps the last edit's value (MERGED). Close and merge still overlap: answered
 * in order, merge's answer is the last word and nothing is asked; in reverse, the page is asked
 * once after both, and shows the server's word.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange as documentCache, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdl = /* GraphQL */ `
  enum IssueState { OPEN CLOSED MERGED }
  type Issue { id: ID! title: String! body: String! state: IssueState! }
  type IssuePayload { issue: Issue }
  type Query { issue(id: ID!): Issue }
  type Mutation { closeIssue(id: ID!): IssuePayload reopenIssue(id: ID!): IssuePayload mergeIssue(id: ID!): IssuePayload }
`;

const files = {
  'IssuePage.tsx': `import { startMutation, startQuery } from './graphql';
export { graphcache } from './graphql.cache';

/** Every state the page rendered, in order. */
export const seen: string[] = [];
export const handles: { close?: () => Promise<unknown>; reopen?: () => Promise<unknown>; merge?: () => Promise<unknown> } = {};

export function IssuePage({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  const mutation = startMutation();
  if (!issue) return null;
  if (seen.at(-1) !== issue.state) seen.push(issue.state);
  handles.close = () => mutation.closeIssue({ id: issue.id }, { optimistic: { issue: { id: issue.id, state: 'CLOSED' } } });
  handles.reopen = () => mutation.reopenIssue({ id: issue.id }, { optimistic: { issue: { id: issue.id, state: 'OPEN' } } });
  handles.merge = () => mutation.mergeIssue({ id: issue.id }, { optimistic: { issue: { id: issue.id, state: 'MERGED' } } });
  return <p>{issue.title}: {issue.body} ({issue.state})</p>;
}
`,
};

/**
 * The server: each mutation waits until the test answers it. `ran` says when it changes the
 * state: when it is called (the order the client called them in) or when it answers. A mutation
 * in `failing` changes nothing and answers with an error.
 */
function createServer(ran: 'as called' | 'as answered', failing: readonly string[] = []) {
  const schema = buildSchema(sdl);
  const issue = { __typename: 'Issue', id: 'i1', title: 'Flaky', body: 'It fails', state: 'OPEN' };
  const waiting = new Map<string, () => void>();
  const server = {
    requests: [] as string[],
    issue,
    answer: (name: string) => waiting.get(name)?.(),
    held: (name: string) => waiting.has(name),
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(body.operationName);
      const mutation = /close|reopen|merge/i.exec(body.operationName)?.[0].toLowerCase();
      const state = mutation === 'close' ? 'CLOSED' : mutation === 'merge' ? 'MERGED' : 'OPEN';
      if (mutation) {
        const fails = failing.includes(mutation);
        if (ran === 'as called' && !fails) issue.state = state;
        const said = { ...issue };
        await new Promise<void>((resume) => waiting.set(mutation, resume));
        waiting.delete(mutation);
        if (fails) return Response.json({ data: null, errors: [{ message: `cannot ${mutation}` }] });
        if (ran === 'as answered') issue.state = state;
        // The answer is what the server held after this mutation ran.
        const answer = () => ({ issue: ran === 'as called' ? said : { ...issue } });
        const result = await execute({
          schema,
          document: parse(body.query),
          rootValue: { closeIssue: answer, reopenIssue: answer, mergeIssue: answer },
          variableValues: body.variables,
        });
        return Response.json(JSON.parse(JSON.stringify(result)));
      }
      const result = await execute({
        schema,
        document: parse(body.query),
        rootValue: { issue: () => ({ ...issue }) },
        variableValues: body.variables,
      });
      return Response.json(JSON.parse(JSON.stringify(result)));
    },
  };
  return server;
}

describe.each(['react', 'preact'] as const)('%s', (framework: Framework) => {
  let built: ReturnType<typeof build> | undefined;
  const project = () =>
    (built ??= build('overlap-reversed', framework, sdl, files, 'IssuePage.tsx', {
      graphcache: true,
      mutationResults: 'shared',
    }));

  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it.each([
      ['in reverse', 'as called'],
      ['in reverse', 'as answered'],
      ['in order', 'as called'],
      ['in order', 'as answered'],
    ] as const)(
      "close then reopen, answered %s, run %s: OPEN while they overlap, never CLOSED in between, then the server's word",
      async (order, ran) => {
        const { exports } = await project();
        exports.seen.length = 0;
        const server = createServer(ran);
        const exchange =
          cache === 'Graphcache' ? graphcache({ ...exports.graphcache, logger: () => {} }) : documentCache;
        const client = new Client({
          url: 'http://127.0.0.1:9/graphql',
          exchanges: [exchange, afterCacheExchange(), fetchExchange],
          fetch: server.fetch as never,
          preferGetMethod: false,
        });
        const log = requestLog(client);
        const view = await viewOf(framework, window as never);
        const { Provider, QueryBoundary } = view.bindings;
        view.render(
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
              view.h(exports.IssuePage, { id: 'i1' }),
            ),
          ),
        );
        try {
          await until(() => expect(view.text()).toBe('Flaky: It fails (OPEN)'));
          const close = exports.handles.close();
          await until(() => expect(server.held('close')).toBe(true));
          await until(() => expect(view.text()).toBe('Flaky: It fails (CLOSED)'));
          const reopen = exports.handles.reopen();
          await until(() => expect(server.held('reopen')).toBe(true));
          await until(() => expect(view.text()).toBe('Flaky: It fails (OPEN)'));
          const [first, second] =
            order === 'in reverse' ? (['reopen', 'close'] as const) : (['close', 'reopen'] as const);
          server.answer(first);
          await (first === 'close' ? close : reopen);
          await until(() => expect(view.text()).toBe('Flaky: It fails (OPEN)'));
          server.answer(second);
          await (second === 'close' ? close : reopen);
          // What the server holds once both ran: what the request from after them says.
          const last = ran === 'as called' || order === 'in order' ? 'OPEN' : 'CLOSED';
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe(`Flaky: It fails (${last})`));
          // Answered in another order than the calls: one request settles it, the page asked once after both,
          // for the field the calls wrote (not the first one their results carry). In order, the last answer is
          // the last edit's, as if they had not overlapped: nothing is asked. Run as called, the page already
          // shows the server's word: the request is waited for by its count (a slow render asks it later).
          const settling = order === 'in reverse' ? ['IssuePageQuery'] : [];
          await until(() => expect(server.requests, JSON.stringify(log, null, 1)).toHaveLength(3 + settling.length));
          await until(() =>
            expect(
              log.every((entry) => entry.outcome),
              JSON.stringify(log, null, 1),
            ).toBe(true),
          );
          await new Promise((resolve) => setTimeout(resolve, 30));
          expect(view.text()).toBe(`Flaky: It fails (${last})`);
          expect(exports.seen, JSON.stringify(log, null, 1)).toEqual(
            last === 'OPEN' ? ['OPEN', 'CLOSED', 'OPEN'] : ['OPEN', 'CLOSED', 'OPEN', 'CLOSED'],
          );
          expect(
            log
              .filter(
                (entry) =>
                  entry.operation === 'IssuePageQuery' && entry.reason === 'mutation' && entry.outcome === 'network',
              )
              .map((entry) => entry.cause?.rule),
            JSON.stringify(log, null, 1),
          ).toEqual(settling.map(() => 'writes Issue.state'));
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'IssuePage_close_closeIssueMutation',
            'IssuePage_reopen_reopenIssueMutation',
            ...settling,
          ]);
        } finally {
          server.answer('close');
          server.answer('reopen');
          log.stop();
          view.unmount();
        }
      },
      compileLimit(3),
    );

    it.each([
      ['in reverse', 'as called'],
      ['in reverse', 'as answered'],
      ['in order', 'as called'],
      ['in order', 'as answered'],
    ] as const)(
      "close, reopen and merge at once, reopen failing first, close and merge answered %s, run %s: MERGED until the server's word",
      async (order, ran) => {
        const { exports } = await project();
        exports.seen.length = 0;
        const server = createServer(ran, ['reopen']);
        const exchange =
          cache === 'Graphcache' ? graphcache({ ...exports.graphcache, logger: () => {} }) : documentCache;
        const client = new Client({
          url: 'http://127.0.0.1:9/graphql',
          exchanges: [exchange, afterCacheExchange(), fetchExchange],
          fetch: server.fetch as never,
          preferGetMethod: false,
        });
        const log = requestLog(client);
        const view = await viewOf(framework, window as never);
        const { Provider, QueryBoundary } = view.bindings;
        view.render(
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'loading', fallback: (error: Error) => `failed: ${error.message}` },
              view.h(exports.IssuePage, { id: 'i1' }),
            ),
          ),
        );
        try {
          await until(() => expect(view.text()).toBe('Flaky: It fails (OPEN)'));
          const close = exports.handles.close();
          await until(() => expect(server.held('close')).toBe(true));
          await until(() => expect(view.text()).toBe('Flaky: It fails (CLOSED)'));
          const reopen = exports.handles.reopen().then(
            () => 'done',
            () => 'failed',
          );
          await until(() => expect(server.held('reopen')).toBe(true));
          await until(() => expect(view.text()).toBe('Flaky: It fails (OPEN)'));
          const merge = exports.handles.merge();
          await until(() => expect(server.held('merge')).toBe(true));
          await until(() => expect(view.text()).toBe('Flaky: It fails (MERGED)'));
          // Reopen fails: taken back, under the last edit's value, which stays.
          server.answer('reopen');
          expect(await reopen).toBe('failed');
          await new Promise((resolve) => setTimeout(resolve, 30));
          expect(view.text()).toBe('Flaky: It fails (MERGED)');
          const [first, second] =
            order === 'in reverse' ? (['merge', 'close'] as const) : (['close', 'merge'] as const);
          server.answer(first);
          await (first === 'close' ? close : merge);
          await new Promise((resolve) => setTimeout(resolve, 30));
          expect(view.text()).toBe('Flaky: It fails (MERGED)');
          server.answer(second);
          await (second === 'close' ? close : merge);
          // What the server holds once both ran.
          const last = ran === 'as called' || order === 'in order' ? 'MERGED' : 'CLOSED';
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe(`Flaky: It fails (${last})`));
          // The failed reopen asks nothing; close and merge answered in reverse ask the page once after both
          // (waited for by its count: run as called, the page already shows the server's word).
          const settling = order === 'in reverse' ? ['IssuePageQuery'] : [];
          await until(() => expect(server.requests, JSON.stringify(log, null, 1)).toHaveLength(4 + settling.length));
          await until(() =>
            expect(
              log.every((entry) => entry.outcome),
              JSON.stringify(log, null, 1),
            ).toBe(true),
          );
          await new Promise((resolve) => setTimeout(resolve, 30));
          expect(view.text()).toBe(`Flaky: It fails (${last})`);
          expect(exports.seen, JSON.stringify(log, null, 1)).toEqual([
            'OPEN',
            'CLOSED',
            'OPEN',
            'MERGED',
            ...(last === 'CLOSED' ? ['CLOSED'] : []),
          ]);
          expect(
            log
              .filter(
                (entry) =>
                  entry.operation === 'IssuePageQuery' && entry.reason === 'mutation' && entry.outcome === 'network',
              )
              .map((entry) => entry.cause?.rule),
            JSON.stringify(log, null, 1),
          ).toEqual(settling.map(() => 'writes Issue.state'));
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'IssuePage_close_closeIssueMutation',
            'IssuePage_reopen_reopenIssueMutation',
            'IssuePage_merge_mergeIssueMutation',
            ...settling,
          ]);
        } finally {
          for (const name of ['close', 'reopen', 'merge']) server.answer(name);
          log.stop();
          view.unmount();
        }
      },
      compileLimit(3),
    );
  });
});
