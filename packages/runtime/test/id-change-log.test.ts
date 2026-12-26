/**
 * One change of a mounted query's variables that the cache answers is one entry of the request
 * log, `(arguments) [cache]`, in Preact as in React: a re-subscription of the same read is not
 * another read of the app. Preact's binding reads the cache ahead of its hook (which has no
 * result for new variables outside Suspense mode); that look is no request of its own.
 */
import { cacheExchange as documentCache, fetchExchange, gql, type Client, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, execute, parse } from 'graphql';
import { rmSync } from 'node:fs';
import { afterAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { build, scratch } from './compiled-project.ts';
import { frameworks, mount, sleep, type Framework } from './framework-views.ts';
import { until } from './scenarios.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SDL =
  'type Todo { id: ID! text: String! done: Boolean! } type Query { todo(id: ID!): Todo } type Mutation { toggle(id: ID!): Todo }';
const FILES = {
  'App.tsx': `import { connect, startQuery } from './graphql';
export { connect };
export function ById({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <p>{todo ? todo.text : 'none'};</p>;
}
`,
};
const schema = buildSchema(SDL);
const fetch = async (_url: unknown, init?: { body?: unknown }) => {
  const body = JSON.parse(String(init?.body)) as { query: string; variables?: Record<string, unknown> };
  const rootValue = {
    todo: ({ id }: { id: string }) => ({ id, text: `todo ${id}`, done: false }),
    toggle: ({ id }: { id: string }) => ({ id, text: `todo ${id}`, done: true }),
  };
  return Response.json(
    await execute({ schema, document: parse(body.query), rootValue, variableValues: body.variables }),
  );
};

/** `ById` mounted on a client with these exchanges; `show(id)` renders it with that id and waits until it shows it. */
async function setup(name: string, framework: Framework, exchanges: Exchange[]) {
  const app = (await build(name, framework, SDL, FILES, 'App.tsx')).exports as {
    ById: unknown;
    connect(options: object): { client: Client };
  };
  const { client } = app.connect({ url: 'http://127.0.0.1:9/graphql', fetch, preferGetMethod: false, exchanges });
  const view = mount(framework);
  const log = requestLog(client);
  const show = async (id: string) => {
    view.render(client, view.h(app.ById, { key: 'todo', id }));
    await until(() => expect(view.text()).toBe(`todo ${id};`));
    await sleep(100);
  };
  return { client, view, log, show };
}

it.each(frameworks)(
  '%s: an id change the cache answers is one entry of the request log',
  async (framework) => {
    const { view, log, show } = await setup('id-change-log', framework, [documentCache, fetchExchange]);
    try {
      await show('1');
      await show('2');
      const from = log.length;
      // Back to the first id: the cache has its result.
      await show('1');
      expect(log.lines.slice(from)).toEqual(['query App_ByIdQuery (arguments) [cache]']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

it.each(frameworks)(
  '%s: under Graphcache, an id change the cache answers is one entry of the request log',
  async (framework) => {
    const { view, log, show } = await setup('id-change-log-graphcache', framework, [
      graphcache({}),
      afterCacheExchange(),
      fetchExchange,
    ]);
    try {
      await show('1');
      await show('2');
      const from = log.length;
      await show('1');
      expect(log.lines.slice(from)).toEqual(['query App_ByIdQuery (arguments) [cache]']);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);

// After a mutation that returns a Todo, urql's document cache drops what it has of every query
// with a Todo: the id the view goes back to is asked again. One request, and the hook's read of
// its answer (React's hook reads it again after Suspense), as in React: no look at the cache
// that missed, no second one once the answer is in.
it.each(frameworks)(
  '%s: an id change after a mutation emptied the cache is its request, and the read of its answer',
  async (framework) => {
    const { client, view, log, show } = await setup('id-change-log-mutation', framework, [
      documentCache,
      fetchExchange,
    ]);
    try {
      await show('1');
      await show('2');
      await client.mutation(gql`mutation Toggle { toggle(id: "2") { id done } }`, {}).toPromise();
      await sleep(100);
      const from = log.length;
      await show('1');
      expect(log.lines.slice(from)).toEqual([
        'query App_ByIdQuery (arguments)',
        'query App_ByIdQuery (arguments) [cache]',
      ]);
    } finally {
      view.unmount();
    }
  },
  compileLimit(1),
);
