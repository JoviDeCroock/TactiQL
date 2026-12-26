/**
 * What a page shows and asks around a mutation whose result selects only what its call reads
 * (`mutationResults: 'own'`, the default), rendered by the compiled app, React and Preact, on
 * urql's document cache and on Graphcache, counting every request.
 *
 * The page shows an issue's title and state. Closing the issue also changes its title on the
 * server, which no call here names: that is why the page is asked again unless the result has
 * every field it shows, or the call says not to.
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
  type Issue { id: ID! title: String! state: String! }
  type Query { issue(id: ID!): Issue }
  type Mutation { closeIssue(id: ID!): Issue! }
`;

const files = {
  'IssuePage.tsx': `import { startMutation, startQuery } from './graphql';
export { graphcache } from './graphql.cache';

export const seen: string[] = [];
export const handles: Record<string, () => Promise<unknown>> = {};

export function IssuePage({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  const mutation = startMutation();
  if (!issue) return null;
  const shown = issue.title + ' ' + issue.state;
  if (seen.at(-1) !== shown) seen.push(shown);
  handles.plain = () => mutation.closeIssue({ id: issue.id });
  handles.optimistic = () => mutation.closeIssue({ id: issue.id }, { optimistic: { id: issue.id, state: 'CLOSED' } });
  handles.quiet = () => mutation.closeIssue({ id: issue.id }, { optimistic: { id: issue.id, state: 'CLOSED' }, refetch: false });
  handles.reads = async () => {
    const closed = await mutation.closeIssue({ id: issue.id });
    return closed.title + closed.state;
  };
  return <p>{shown}</p>;
}
`,
};

function createServer() {
  const schema = buildSchema(sdl);
  const issue = { id: 'i1', title: 'Flaky', state: 'OPEN' };
  let answer: (() => void) | undefined;
  const server = {
    requests: [] as string[],
    held: () => !!answer,
    answer: () => answer?.(),
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(/close/.test(body.operationName) ? 'close' : body.operationName);
      if (/close/.test(body.operationName)) {
        await new Promise<void>((resume) => {
          answer = resume;
        });
        Object.assign(issue, { title: 'Fixed', state: 'CLOSED' });
      }
      const result = await execute({
        schema,
        document: parse(body.query),
        rootValue: { issue: () => ({ ...issue }), closeIssue: () => ({ ...issue }) },
        variableValues: body.variables,
      });
      return Response.json(JSON.parse(JSON.stringify(result)));
    },
  };
  return server;
}

describe.each(['react', 'preact'] as const)('%s', (framework: Framework) => {
  let built: ReturnType<typeof build> | undefined;
  const project = () => (built ??= build('own-results', framework, sdl, files, 'IssuePage.tsx', { graphcache: true }));

  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it.each([
      ['plain', 'asks the page once and shows its answer', ['Flaky OPEN', 'Fixed CLOSED'], 1],
      [
        'optimistic',
        'keeps the optimistic value until the page is asked, never the old one in between',
        ['Flaky OPEN', 'Flaky CLOSED', 'Fixed CLOSED'],
        1,
      ],
      [
        'quiet',
        'asks nothing with refetch: false: the page keeps what the result does not have',
        ['Flaky OPEN', 'Flaky CLOSED'],
        0,
      ],
      ['reads', 'asks nothing when the call reads every field the page shows', ['Flaky OPEN', 'Fixed CLOSED'], 0],
    ] as const)(
      '%s: %s',
      async (call, _what, seen, asked) => {
        const { exports } = await project();
        exports.seen.length = 0;
        const server = createServer();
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
          await until(() => expect(view.text()).toBe('Flaky OPEN'));
          const done = exports.handles[call]();
          await until(() => expect(server.held()).toBe(true));
          await until(() =>
            expect(view.text()).toBe(call === 'optimistic' || call === 'quiet' ? 'Flaky CLOSED' : 'Flaky OPEN'),
          );
          server.answer();
          await done;
          await until(() => expect(view.text(), JSON.stringify(log, null, 1)).toBe(seen.at(-1)));
          await until(() =>
            expect(
              log.every((entry) => entry.outcome),
              JSON.stringify(log, null, 1),
            ).toBe(true),
          );
          await new Promise((resolve) => setTimeout(resolve, 30));
          expect(exports.seen).toEqual(seen);
          expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
            'IssuePageQuery',
            'close',
            ...Array(asked).fill('IssuePageQuery'),
          ]);
        } finally {
          server.answer();
          log.stop();
          view.unmount();
        }
      },
      compileLimit(3),
    );
  });
});
