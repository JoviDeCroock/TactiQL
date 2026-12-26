/**
 * A member of an interface the config says has no key (`keys: { Bot: null }`) still gets the
 * interface's key selected with its siblings (`author { ... on Node { id } }`), so a Bot author
 * comes with its `id`. That `id` is an extra field, never its key: on urql's document cache and on
 * Graphcache with the generated `graphql.cache.ts`, the Bot stays inside the issue that holds it,
 * and a mutation's result for it patches nothing on screen. Keyed as by default, the same result
 * updates the issue in place. With `refetch: false` nothing is asked again on either cache: the
 * Bot's issue stays as it was, the keyed Bot's is patched. Compiled by the compiler
 * (compiled-project.ts), on React.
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
import { build, scratch, viewOf } from './compiled-project.ts';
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
  interface Node { id: ID! }
  interface Actor { login: String! }
  type User implements Node & Actor { id: ID! login: String! name: String }
  type Bot implements Node & Actor { id: ID! login: String! }
  type Organization implements Node & Actor { id: ID! login: String! }
  type Issue implements Node { id: ID! title: String! author: Actor }
  type Query { node(id: ID!): Node issue(id: ID!): Issue }
  type Mutation { renameActor(id: ID!, login: String!): Actor }
`;

const app = `import { startMutation, startQuery } from './graphql';
export { graphcache } from './graphql.cache';

export const handles: { rename?: (id: string, login: string) => Promise<unknown>; renameOnly?: (id: string, login: string) => Promise<unknown> } = {};

export function Issue({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  const mutation = startMutation();
  handles.rename = (actor, login) => mutation.renameActor({ id: actor, login }).then((changed) => changed?.login);
  handles.renameOnly = (actor, login) => mutation.renameActor({ id: actor, login }, { refetch: false }).then((changed) => changed?.login);
  return <p>{issue?.title} by {issue?.author?.login};</p>;
}
`;

/**
 * GitHub's case: the issue's author is a Bot. Every request by operation, and what came back; a
 * query asked after the mutation waits until `release()`, so what shows before is the patch or nothing.
 */
function createServer() {
  const schema = buildSchema(sdl);
  const bot = { __typename: 'Bot', id: 'b1', login: 'dependabot' };
  const rootValue = {
    issue: ({ id }: { id: string }) => ({ id, title: 'Bump urql', author: bot }),
    renameActor: ({ login }: { login: string }) => ((bot.login = login), bot),
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const server = {
    requests: [] as string[],
    answers: [] as unknown[],
    release,
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(body.operationName);
      if (server.requests.some((name) => name.endsWith('Mutation')) && body.operationName === 'App_IssueQuery')
        await held;
      const result = JSON.parse(
        JSON.stringify(
          await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables }),
        ),
      );
      server.answers.push(result.data);
      return Response.json(result);
    },
  };
  return server;
}

describe.each([
  ['keys: { Bot: null }', { Bot: null }],
  ['every type keyed by id (the default)', undefined],
] as const)('%s', (_name, keys) => {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  const project = async () =>
    (built ??= await build(`keyless-${keys ? 'bot' : 'default'}`, 'react', sdl, { 'App.tsx': app }, 'App.tsx', {
      graphcache: true,
      ...(keys ? { keys } : {}),
    }));

  it(
    `selects the key of every Actor through Node; the mutation's entities and Graphcache's keys ${keys ? 'leave the Bot out' : 'have the Bot'}`,
    async () => {
      const { exports, compiled } = await project();
      expect(compiled['App.tsx']).toContain(
        'author {\\n      __typename\\n      login\\n      ... on Node {\\n        __typename\\n        id\\n      }\\n    }',
      );
      const entities = /"entities":(\{.*?\}\})\}/.exec(compiled['App.tsx']!)![1]!;
      expect(Object.keys(JSON.parse(entities)).sort()).toEqual(
        keys ? ['Organization', 'User'] : ['Bot', 'Organization', 'User'],
      );
      // Keyed by id, Graphcache's own default: no entry. Set to null: embedded, whatever it carries.
      if (keys) expect(exports.graphcache.keys.Bot({ __typename: 'Bot', id: 'b1' })).toBeNull();
      else expect(exports.graphcache.keys.Bot).toBeUndefined();
    },
    compileLimit(2),
  );

  describe.each([
    ['document cache', '', false],
    ['document cache', ', refetch: false', true],
    ['Graphcache', '', false],
    ['Graphcache', ', refetch: false', true],
  ] as const)('%s%s', (cache, _label, only) => {
    // refetch: false asks nothing again, whatever the rule would have (docs: the mutations guide).
    const asked = keys && cache === 'document cache' && !only;
    const mutation = only ? 'App_renameOnly_renameActorMutation' : 'App_rename_renameActorMutation';
    it(
      `a mutation's result for the Bot${only ? ', with refetch: false,' : ''} ${keys ? `patches nothing: the Bot, id and all, is not an object of its own${asked ? ' (urql asks the issue again)' : ''}` : 'updates the issue in place'}`,
      async () => {
        const { exports } = await project();
        const server = createServer();
        // What Graphcache's own store holds as the entity Bot:b1 once the issue is written.
        let stored: unknown;
        const updates = {
          Mutation: {
            renameActor: (_result: unknown, _args: unknown, store: any) =>
              void (stored = store.inspectFields({ __typename: 'Bot', id: 'b1' })),
          },
        };
        const exchange =
          cache === 'Graphcache' ? graphcache({ ...exports.graphcache, updates, logger: () => {} }) : documentCache;
        const client = new Client({
          url: 'http://127.0.0.1:9/graphql',
          exchanges: [exchange, afterCacheExchange(), fetchExchange],
          fetch: server.fetch as never,
          preferGetMethod: false,
        });
        const log = requestLog(client);
        const view = await viewOf('react', window as never);
        const { Provider, QueryBoundary } = view.bindings;
        view.render(
          view.h(
            Provider,
            { value: client },
            view.h(
              QueryBoundary,
              { pending: 'loading;', fallback: (error: Error) => `failed: ${error.message};` },
              view.h(exports.Issue, { id: 'i1' }),
            ),
          ),
        );
        try {
          await until(() => expect(view.text()).toBe('Bump urql by dependabot;'));
          // The Bot came with its id.
          expect(JSON.stringify(server.answers[0])).toContain(
            '"author":{"__typename":"Bot","login":"dependabot","id":"b1"}',
          );
          // The screen's query is subscribed: urql's useQuery does it in a passive effect after the commit, and its
          // mount is answered from the cache. Before that, a mutation's result makes urql's document cache drop the
          // issue, and the subscription asks it again (also with refetch: false); not what this file is about.
          await until(() =>
            expect(log.map((entry) => [entry.reason, entry.outcome])).toEqual([
              ['mount', 'cache'],
              ['mount', 'network'],
              ['mount', 'cache'],
            ]),
          );
          expect(await exports.handles[only ? 'renameOnly' : 'rename']!('b1', 'renovate')).toBe('renovate');
          // Every request the mutation leads to, once its result is handled: the issue asked again only where nothing was patched.
          await until(() =>
            expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
              'App_IssueQuery',
              mutation,
              ...(asked ? ['App_IssueQuery'] : []),
            ]),
          );
          await until(() =>
            expect(log.every((entry) => entry.outcome || entry.operation === 'App_IssueQuery')).toBe(true),
          );
          // Patched, or not: a query asked again is held, so it is not what shows.
          await until(() =>
            expect(view.text(), JSON.stringify(log, null, 1)).toBe(`Bump urql by ${keys ? 'dependabot' : 'renovate'};`),
          );
          // Why urql's document cache asked the issue again, or left it alone.
          if (cache === 'document cache')
            expect(
              log.find((entry) => entry.kind === 'mutation')?.skipped?.map((one) => one.rule) ?? [],
              JSON.stringify(log, null, 1),
            ).toEqual(asked ? [] : [only ? 'refetch: false' : 'patched']);
          if (asked)
            expect(log.at(-1), JSON.stringify(log, null, 1)).toMatchObject({
              operation: 'App_IssueQuery',
              reason: 'mutation',
              cause: { rule: 'it can hold Bot' },
            });
          if (cache === 'Graphcache')
            expect(stored).toEqual(
              keys ? [] : expect.arrayContaining([expect.objectContaining({ fieldName: 'login' })]),
            );
        } finally {
          server.release();
          log.stop();
          view.unmount();
        }
      },
      compileLimit(2),
    );
  });
});
