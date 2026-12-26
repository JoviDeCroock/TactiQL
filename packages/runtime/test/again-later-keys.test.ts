/**
 * `startQuery(todo)` with the compiler's own output (compiled-project.ts), on React and Preact:
 *
 * - with a `<Later>` inside the component, against graphql-js 17.1 answering `@defer`
 *   (incremental.ts), on urql's document cache and on Graphcache given the generated
 *   `graphql.cache.ts`: the todo's own query shows with its first payload and `pending` in place
 *   of the part, the part when it comes, one request for both;
 * - on Graphcache with custom `keyFields` and the generated `graphql.cache.ts`: a `Todo` keyed by
 *   `slug` alone (no `id`, no `node`: asked again by `todoBySlug`, `refetch: { Todo: 'todoBySlug' }`).
 *   Each row is asked once, by its slug, and a mutation whose result is the todo updates the
 *   row's own query in place, without a request: Graphcache keys it as tactiql does.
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
import { createDeferServer, gate, sdl as deferSdl } from './incremental.ts';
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

const tasks = async (count = 10) => {
  for (let round = 0; round < count; round++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const later = `import { Later, startQuery, type Todo } from './graphql';
export { graphcache } from './graphql.cache';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return (
    <section>
      <p>{todo.text}: {more.note};</p>
      <Later pending={<p>Loading comments…</p>}>
        <Comments todo={more} />
      </Later>
    </section>
  );
}

export function Page({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo ? <Details todo={todo} /> : <p>none</p>;
}
`;

const slugSdl = /* GraphQL */ `
  type User { id: ID! name: String! }
  type Todo { slug: String! text: String! author: User! }
  type Query { todos: [Todo!]! todoBySlug(slug: String!): Todo }
  type Mutation { setAuthor(slug: String!, name: String!): Todo }
`;

const keyed = `import { startMutation, startQuery, type Todo } from './graphql';
export { graphcache } from './graphql.cache';

export const handles: { setAuthor?: (slug: string, name: string) => Promise<unknown> } = {};

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <p>{todo.text} by {more.author.name};</p>;
}

export function List() {
  const query = startQuery();
  const mutation = startMutation();
  handles.setAuthor = (slug, name) => mutation.setAuthor({ slug, name }).then((changed) => changed?.author.name);
  return <ul>{query.todos.map((todo) => <li key={todo.slug}><Details todo={todo} /></li>)}</ul>;
}
`;

/** A server of the slug schema: every request, by operation and variables. */
function createSlugServer() {
  const schema = buildSchema(slugSdl);
  const todos = [
    { slug: 'one', text: 'one', author: { id: 'u1', name: 'Ada' } },
    { slug: 'two', text: 'two', author: { id: 'u2', name: 'Grace' } },
  ];
  const rootValue = {
    todos: () => todos,
    todoBySlug: ({ slug }: { slug: string }) => todos.find((todo) => todo.slug === slug) ?? null,
    setAuthor: ({ slug, name }: { slug: string; name: string }) => {
      const todo = todos.find((each) => each.slug === slug);
      if (todo) todo.author = { id: `u-${name}`, name };
      return todo ?? null;
    },
  };
  const server = {
    requests: [] as { operation: string; variables: Record<string, unknown> }[],
    fetch: async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        operationName: string;
        variables?: Record<string, unknown>;
      };
      server.requests.push({ operation: body.operationName, variables: body.variables ?? {} });
      await new Promise((resolve) => setTimeout(resolve, 1));
      return Response.json(
        JSON.parse(
          JSON.stringify(
            await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables }),
          ),
        ),
      );
    },
  };
  return server;
}

describe.each<Framework>(['react', 'preact'])('startQuery(object) compiled (%s)', (framework) => {
  const mount = async (
    client: Client,
    exports: Record<string, any>,
    component: string,
    props: Record<string, unknown> = {},
  ) => {
    const view = await viewOf(framework, window as never);
    const { Provider, QueryBoundary } = view.bindings;
    view.render(
      view.h(
        Provider,
        { value: client },
        view.h(
          QueryBoundary,
          { pending: 'loading;', fallback: (error: Error) => `failed: ${error.message};` },
          view.h(exports[component], props),
        ),
      ),
    );
    return view;
  };

  describe('a <Later> inside the component', () => {
    let built: Awaited<ReturnType<typeof build>> | undefined;
    const project = async () =>
      (built ??= await build('again-later', framework, deferSdl, { 'App.tsx': later }, 'App.tsx', {
        refetch: { Todo: 'todo' },
        graphcache: true,
        mutationResults: 'shared',
      }));

    it(
      'compiles',
      async () => {
        await project();
      },
      compileLimit(1),
    );

    describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
      it(
        "the todo's own query shows with its first payload, pending in place of the part, then the part: one request for both",
        async () => {
          const { exports } = await project();
          const server = createDeferServer();
          const comments = gate();
          server.hold = (request) =>
            server.requests[request]!.operation === 'App_DetailsQuery' ? comments.promise : undefined;
          const cacheExchange = cache === 'Graphcache' ? graphcache({ ...exports.graphcache }) : documentCache;
          const client = new Client({
            url: 'http://localhost/graphql',
            exchanges: [cacheExchange, afterCacheExchange(), fetchExchange],
            fetch: server.fetch,
            preferGetMethod: false,
          });
          const log = requestLog(client);
          const view = await mount(client, exports, 'Page', { id: 't1' });
          try {
            await until(() => expect(view.text()).toBe('first: n1;Loading comments…'));
            comments.release();
            await until(() => expect(view.text()).toBe('first: n1;hello'));
            await tasks();
            expect(
              server.requests.map((request) => request.operation),
              log.lines.join(' | '),
            ).toEqual(['App_PageQuery', 'App_DetailsQuery']);
            expect(server.requests[1]!.variables).toMatchObject({ id: 't1', keyed: true });
          } finally {
            comments.release();
            log.stop();
            view.unmount();
          }
        },
        compileLimit(1),
      );
    });
  });

  describe('Graphcache, keyFields [id, slug] and the generated graphql.cache.ts', () => {
    let built: Awaited<ReturnType<typeof build>> | undefined;
    const project = async () =>
      (built ??= await build('again-keys', framework, slugSdl, { 'App.tsx': keyed }, 'App.tsx', {
        keyFields: ['id', 'slug'],
        refetch: { Todo: 'todoBySlug' },
        graphcache: true,
        mutationResults: 'shared',
      }));

    it(
      'generates keys for the todo by its slug',
      async () => {
        const { exports } = await project();
        expect(exports.graphcache.keys.Todo({ __typename: 'Todo', slug: 'one' })).toBe('one');
        expect(exports.graphcache.keys.User).toBeUndefined();
      },
      compileLimit(1),
    );

    it(
      'each row asks its todo once, by its slug; a mutation whose result is the todo updates the row in place, without a request',
      async () => {
        const { exports } = await project();
        const server = createSlugServer();
        const warnings: unknown[] = [];
        // What Graphcache's own store holds of the todo by its slug once the mutation's result is written: by the generated
        // keys only (without them a Todo has no key and stays inside its parent). Its warnings print once per process.
        let stored: unknown;
        const updates = {
          Mutation: {
            setAuthor: (_result: unknown, _args: unknown, cache: any) => {
              stored = cache.resolve(cache.resolve({ __typename: 'Todo', slug: 'two' }, 'author'), 'name');
            },
          },
        };
        const client = new Client({
          url: 'http://localhost/graphql',
          exchanges: [
            graphcache({
              ...exports.graphcache,
              updates,
              logger: (severity: string, message: string) => void (severity !== 'debug' && warnings.push(message)),
            }),
            afterCacheExchange(),
            fetchExchange,
          ],
          fetch: server.fetch as never,
          preferGetMethod: false,
        });
        const log = requestLog(client);
        const view = await mount(client, exports, 'List');
        try {
          await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
          await tasks();
          const details = () =>
            server.requests
              .filter((request) => /Details/.test(request.operation))
              .map((request) => request.variables.slug)
              .sort();
          expect(details(), log.lines.join(' | ')).toEqual(['one', 'two']);
          const asked = server.requests.length;
          expect(await exports.handles.setAuthor('two', 'Linus')).toBe('Linus');
          await until(() => expect(view.text()).toBe('one by Ada;two by Linus;'));
          await tasks();
          // The mutation and nothing else: Graphcache wrote the result over the todo it keys by its slug.
          expect(
            server.requests.slice(asked).map((request) => request.operation),
            log.lines.join(' | '),
          ).toEqual(['App_setAuthor_setAuthorMutation']);
          expect(stored).toBe('Linus');
          expect(warnings).toEqual([]);
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );
  });
});
