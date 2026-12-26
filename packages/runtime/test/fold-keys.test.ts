/**
 * A `Node` read by `__typename`: the code reads `title` of an Issue and `id` of every other Node,
 * so each other type's fragment, `... on User { __typename id }`, only repeats the `__typename id`
 * its set selects for every Node, and the document leaves it out. A User still comes with its key:
 * Graphcache stores it as `User:u1`, an object of its own, and a mutation's result for it is
 * patched on screen with urql's document cache, as with the document printed with each repeat.
 * Compiled by the compiler (compiled-project.ts), on React.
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
  type Issue implements Node { id: ID! title: String! }
  type User implements Node { id: ID! name: String }
  type Bot implements Node { id: ID! login: String! }
  type Query { node(id: ID!): Node }
  type Mutation { renameUser(id: ID!, name: String!): User }
`;

const app = `import { startMutation, startQuery } from './graphql';
export { graphcache } from './graphql.cache';

export const handles: { rename?: (id: string, name: string) => Promise<unknown> } = {};

export function Shown({ id }: { id: string }) {
  const node = startQuery().node({ id });
  const mutation = startMutation();
  handles.rename = (user, name) => mutation.renameUser({ id: user, name }).then((changed) => changed?.id);
  return <p>{node?.__typename === 'Issue' ? node.title : \`\${node?.__typename} \${node?.id}\`};</p>;
}
`;

/** Every request by operation, and what came back. */
function createServer() {
  const schema = buildSchema(sdl);
  const user = { __typename: 'User', id: 'u1', name: 'Ada' };
  const rootValue = {
    node: ({ id }: { id: string }) => (id === user.id ? user : null),
    renameUser: ({ name }: { name: string }) => ((user.name = name), user),
  };
  const server = {
    requests: [] as string[],
    answers: [] as unknown[],
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push(body.operationName);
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
  ['the document', false],
  ['the document printed with each repeat', true],
] as const)('%s', (_name, repeats) => {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  const project = async () => {
    if (built) return built;
    const before = process.env.TACTIQL_PRINT_REPEATS;
    if (repeats) process.env.TACTIQL_PRINT_REPEATS = '1';
    try {
      return (built = await build(
        `fold-keys-${repeats ? 'repeats' : 'folded'}`,
        'react',
        sdl,
        { 'App.tsx': app },
        'App.tsx',
        { graphcache: true },
      ));
    } finally {
      if (before === undefined) delete process.env.TACTIQL_PRINT_REPEATS;
      else process.env.TACTIQL_PRINT_REPEATS = before;
    }
  };

  it(
    `${repeats ? 'writes' : 'leaves out'} the fragments that only repeat the key; the mutation's entities have every keyed member`,
    async () => {
      const { compiled } = await project();
      const app = compiled['App.tsx']!;
      expect(app).toContain('... on Issue {\\n      __typename\\n      title\\n    }');
      for (const type of ['Bot', 'User']) expect(app.includes(`... on ${type} {`)).toBe(repeats);
      const entities = /"entities":(\{.*?\}\})\}/.exec(app)![1]!;
      expect(Object.keys(JSON.parse(entities)).sort()).toEqual(['User']);
    },
    compileLimit(2),
  );

  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it(
      "a User comes with its key: stored as an object of its own, and a mutation's result for it is patched on screen",
      async () => {
        const { exports } = await project();
        const server = createServer();
        // Where Graphcache's store links the query's node, before the mutation's result is written: the User's key, not an object inside the query.
        let linked: unknown;
        const updates = {
          Mutation: {
            renameUser: (_result: unknown, _args: unknown, store: any) =>
              void (linked ??= store.resolve('Query', 'node', { id: 'u1' })),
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
              view.h(exports.Shown, { id: 'u1' }),
            ),
          ),
        );
        try {
          await until(() => expect(view.text()).toBe('User u1;'));
          expect(server.answers[0]).toEqual({ node_ddac779b: { __typename: 'User', id: 'u1' } });
          await until(() =>
            expect(log.map((entry) => [entry.reason, entry.outcome])).toEqual([
              ['mount', 'cache'],
              ['mount', 'network'],
              ['mount', 'cache'],
            ]),
          );
          expect(await exports.handles.rename!('u1', 'Grace')).toBe('u1');
          // Patched: the screen's query is not asked again.
          await until(() =>
            expect(server.requests, JSON.stringify(log, null, 1)).toEqual([
              'App_ShownQuery',
              'App_rename_renameUserMutation',
            ]),
          );
          await until(() =>
            expect(log.every((entry) => entry.outcome || entry.operation === 'App_ShownQuery')).toBe(true),
          );
          if (cache === 'document cache')
            expect(
              log.find((entry) => entry.kind === 'mutation')?.skipped?.map((one) => one.rule) ?? [],
              JSON.stringify(log, null, 1),
            ).toEqual(['patched']);
          else expect(linked).toBe('User:u1');
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(2),
    );
  });
});
