/**
 * `startQuery(object)` with the compiler's own output, against an in-process server with
 * `node(id:)`, on React and Preact, with urql's document cache and Graphcache.
 */
import { rmSync } from 'node:fs';
import { Client, cacheExchange as documentCache, fetchExchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { buildSchema, defaultFieldResolver, execute, parse, type GraphQLFieldResolver } from 'graphql';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { afterCacheExchange } from '../src/index.ts';
import { requestLog } from '../src/testing.ts';
import { gate, until } from './scenarios.ts';
import { build, scratch, viewOf, type Framework } from './compiled-project.ts';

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
  directive @defer(label: String, if: Boolean! = true) on FRAGMENT_SPREAD | INLINE_FRAGMENT
  interface Node { id: ID! }
  type Comment { id: ID! body: String! }
  type User implements Node { id: ID! name: String! }
  type Todo implements Node { id: ID! text: String! note: String author: User! comments(first: Int): [Comment!]! }
  type Query { node(id: ID!): Node todo(id: ID!): Todo todos: [Todo!]! }
  type Mutation { addTodo(text: String!): Todo! removeTodo(id: ID!): Todo setAuthor(id: ID!, name: String!): Todo }
`;
/** graphql-js's execute() refuses a schema that declares @defer. */
const schema = buildSchema(sdl.replace(/^\s*directive @defer.*$/m, ''));

const app = `import { QueryBoundary, errorsOf, isStale, refetch, startMutation, startQuery, temporaryId, type Todo } from './graphql';

export const handles: {
  refetchMore?: () => Promise<void>;
  refetchNoted?: () => Promise<void>;
  add?: (text: string) => Promise<unknown>;
  remove?: (id: string) => Promise<unknown>;
  setAuthor?: (id: string, name: string) => Promise<unknown>;
} = {};

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  handles.refetchMore = () => refetch(more);
  return <p>{todo.text} by {more.author.name};</p>;
}

export function KeptDetails({ todo }: { todo: Todo }) {
  const more = startQuery(todo, { keepPrevious: true });
  return <p>{todo.text} by {more.author.name}{isStale(more) ? ' (stale)' : ''};</p>;
}

export function Noted({ todo }: { todo: Todo }) {
  const more = startQuery(todo, { partial: true });
  handles.refetchNoted = () => refetch(more);
  const errors = errorsOf(more);
  return <p>{todo.text}: {more.note ?? 'no note'}{errors.length ? \` (\${errors.map((error) => \`\${error.path?.join('.')}: \${error.message}\`).join(', ')})\` : ''}{isStale(more) ? ' (stale)' : ''};</p>;
}

export function Fresh({ todo }: { todo: Todo }) {
  const more = startQuery(todo, { requestPolicy: 'network-only' });
  return <p>{todo.text} by {more.author.name};</p>;
}

export function Pick({ id, show }: { id: string; show: 'noted' | 'fresh' | 'details' | 'none' }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>none</p>;
  if (show === 'noted') return <Noted todo={todo} />;
  if (show === 'fresh') return <Fresh todo={todo} />;
  if (show === 'details') return <Details todo={todo} />;
  return <p>{todo.text};</p>;
}

export function Selected({ id, kept }: { id: string; kept?: boolean }) {
  const todo = startQuery({ keepPrevious: true }).todo({ id });
  if (!todo) return <p>none</p>;
  return kept ? <KeptDetails todo={todo} /> : <Details todo={todo} />;
}

export function Twice({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return <p>none</p>;
  return <div><Details todo={todo} /><Details todo={todo} /></div>;
}

export function List() {
  const query = startQuery();
  const mutation = startMutation();
  handles.add = (text) => mutation.addTodo({ text }, { insert: { into: query.todos, value: { id: temporaryId(), text }, at: 'end' } });
  handles.remove = (id) => mutation.removeTodo({ id }).then((removed) => removed?.id);
  handles.setAuthor = (id, name) => mutation.setAuthor({ id, name }).then((changed) => changed?.author.name);
  return (
    <ul>
      {query.todos.map((todo) => (
        <li key={todo.id}>
          <QueryBoundary pending="waiting;" fallback={(error) => <span>error: {error.message};</span>}>
            <Details todo={todo} />
          </QueryBoundary>
        </li>
      ))}
    </ul>
  );
}
`;

type Request = { operation: string; variables: Record<string, unknown> };

function createServer() {
  const users = [
    { id: 'u1', name: 'Ada' },
    { id: 'u2', name: 'Grace' },
    { id: 'u3', name: 'Linus' },
  ];
  const server = {
    todos: [
      { id: 't1', text: 'one', author: users[0]!, comments: [] },
      { id: 't2', text: 'two', author: users[1]!, comments: [] },
    ] as { id: string; text: string; author: { id: string; name: string }; comments: unknown[] }[],
    requests: [] as Request[],
    /** An answer waits on this after the server computed it. */
    hold: (_request: Request, _number: number): Promise<void> | undefined => undefined,
    failAdd: false,
    /** Todos whose `note` fails (a field's error, with the rest of the data). */
    notesFail: new Set<string>(),
    client(cache: 'document cache' | 'Graphcache', options?: Parameters<typeof graphcache>[0]): Client {
      return new Client({
        url: 'http://localhost/graphql',
        exchanges: [cache === 'Graphcache' ? graphcache(options) : documentCache, afterCacheExchange(), fetchExchange],
        fetch: fetch as never,
        preferGetMethod: false,
      });
    },
  };
  let added = 0;
  const fieldResolver: GraphQLFieldResolver<unknown, unknown> = (source, args, context, info) => {
    if (info.parentType.name !== 'Todo' || info.fieldName !== 'note')
      return defaultFieldResolver(source, args, context, info);
    const { id } = source as { id: string };
    if (server.notesFail.has(id)) throw new Error(`No note for ${id}`);
    return `note of ${id}`;
  };
  const rootValue = {
    todos: () => server.todos,
    todo: ({ id }: { id: string }) => server.todos.find((todo) => todo.id === id) ?? null,
    node: ({ id }: { id: string }) => server.todos.find((todo) => todo.id === id) ?? null,
    addTodo: ({ text }: { text: string }) => {
      if (server.failAdd) throw new Error('Rejected');
      const todo = { id: `n${++added}`, text, author: users[2]!, comments: [] };
      server.todos = [...server.todos, todo];
      return todo;
    },
    removeTodo: ({ id }: { id: string }) => {
      const removed = server.todos.find((todo) => todo.id === id);
      server.todos = server.todos.filter((todo) => todo !== removed);
      return removed ?? null;
    },
    setAuthor: ({ id, name }: { id: string; name: string }) => {
      const todo = server.todos.find((each) => each.id === id);
      if (todo) todo.author = { id: `u-${name}`, name };
      return todo ?? null;
    },
  };
  const fetch = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      operationName: string;
      variables?: Record<string, unknown>;
    };
    const request = { operation: body.operationName, variables: body.variables ?? {} };
    const number = server.requests.push(request) - 1;
    await new Promise((resolve) => setTimeout(resolve, 1));
    const result = await execute({
      schema,
      document: parse(body.query),
      rootValue,
      variableValues: request.variables,
      typeResolver: () => 'Todo',
      fieldResolver,
    });
    const answer = JSON.parse(JSON.stringify(result));
    await server.hold(request, number);
    return Response.json(answer);
  };
  return server;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const tasks = async (count = 5) => {
  for (let round = 0; round < count; round++) await settle();
};

describe.each<Framework>(['react', 'preact'])('startQuery(object) compiled (%s)', (framework) => {
  let exports: Awaited<ReturnType<typeof build>>['exports'];
  beforeAll(async () => {
    exports = (await build('again', framework, sdl, { 'App.tsx': app }, 'App.tsx', { mutationResults: 'shared' }))
      .exports;
  }, compileLimit(1));
  const mount = async (client: Client, component: string, props: Record<string, unknown> = {}) => {
    const view = await viewOf(framework, window as never);
    const { Provider, QueryBoundary } = view.bindings;
    const tree = (name: string, given: Record<string, unknown>) =>
      view.h(
        Provider,
        { value: client },
        view.h(
          QueryBoundary,
          { pending: 'loading;', fallback: (error: Error) => `failed: ${error.message}` },
          view.h(exports[name], given),
        ),
      );
    view.render(tree(component, props));
    return { ...view, show: (name: string, given: Record<string, unknown> = {}) => view.render(tree(name, given)) };
  };
  const details = (server: ReturnType<typeof createServer>) =>
    server.requests
      .filter((request) => /Details/.test(request.operation))
      .map((request) => `${request.operation}(${request.variables.id})`);

  describe.each(['document cache', 'Graphcache'] as const)('%s', (cache) => {
    it(
      'A1 the same object in two mounted components: one request for both (README: "One request per object shown")',
      async () => {
        const server = createServer();
        const client = server.client(cache);
        const log = requestLog(client);
        const view = await mount(client, 'Twice', { id: 't1' });
        try {
          await until(() => expect(view.text()).toBe('one by Ada;one by Ada;'));
          await tasks(10);
          // Both show the same data, from one request: urql shares the key.
          expect(details(server)).toEqual(['App_DetailsQuery(t1)']);
          expect(log.sent.filter((line) => /Details/.test(line)).length, log.lines.join(' | ')).toBe(
            details(server).length,
          );
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      'A2 a list: one request per row, each row its own author, and every sent line is a request',
      async () => {
        const server = createServer();
        const client = server.client(cache);
        const log = requestLog(client);
        const view = await mount(client, 'List');
        try {
          await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
          await settle();
          await tasks(10);
          expect(details(server).sort()).toEqual(['App_DetailsQuery(t1)', 'App_DetailsQuery(t2)']);
          expect(
            log.sent.length,
            `${log.lines.join(' | ')} / ${server.requests.map((request) => request.operation).join(',')}`,
          ).toBe(server.requests.length);
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    // Preact: a subtree suspended under a Suspense is not rendered again with new props until it resolves (the page stays on
    // `loading;`, nothing is asked for the second object until the first one's answer comes): Preact's own, not startQuery(todo)'s.
    it.skipIf(framework === 'preact')(
      "A3 the component is handed another object while the first one's answer is on its way: the late answer never shows under the later object",
      async () => {
        const server = createServer();
        const first = gate();
        server.hold = (request) =>
          /Details/.test(request.operation) && request.variables.id === 't1' ? first.promise : undefined;
        const view = await mount(server.client(cache), 'Selected', { id: 't1' });
        try {
          await until(() => expect(details(server)).toEqual(['App_DetailsQuery(t1)']));
          view.show('Selected', { id: 't2' });
          await until(() =>
            expect(
              view.text(),
              `the server saw ${server.requests.map((request) => `${request.operation}(${request.variables.id})`).join(', ')}`,
            ).toBe('two by Grace;'),
          );
          first.release();
          await tasks(20);
          expect(view.text()).toBe('two by Grace;');
          // And back: the first object's own answer.
          view.show('Selected', { id: 't1' });
          await until(() => expect(view.text()).toBe('one by Ada;'));
        } finally {
          first.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "A4 startQuery(todo, { keepPrevious: true }) handed another object: pending while it loads, never the earlier object's data under it",
      async () => {
        const server = createServer();
        const second = gate();
        server.hold = (request) =>
          /Details/.test(request.operation) && request.variables.id === 't2' ? second.promise : undefined;
        const view = await mount(server.client(cache), 'Selected', { id: 't1', kept: true });
        try {
          await until(() => expect(view.text()).toBe('one by Ada;'));
          const shown = new Set<string>();
          const watching = setInterval(() => shown.add(view.text()), 0);
          view.show('Selected', { id: 't2', kept: true });
          await until(() => expect(details(server)).toContain('App_KeptDetailsQuery(t2)'));
          await tasks(10);
          shown.add(view.text());
          // Pending: the boundary's fallback (React keeps the hidden earlier tree in the document).
          expect(view.text()).toMatch(/loading;$/);
          second.release();
          await until(() => expect(view.text()).toBe('two by Grace;'));
          clearInterval(watching);
          // The earlier object's data never shows under the later one: not "two by Ada", stale or not.
          expect([...shown].filter((text) => text.includes('two by Ada'))).toEqual([]);
        } finally {
          second.release();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      'A5 the object is deleted on the server, then refetch(more): the boundary of that row says it is gone, the other rows stay',
      async () => {
        const server = createServer();
        const view = await mount(server.client(cache), 'List');
        try {
          await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
          await settle();
          // Deleted elsewhere: the list still holds t2 (the last Details rendered is t2's: handles.refetchMore is its).
          server.todos = server.todos.filter((todo) => todo.id !== 't2');
          const outcome = await exports.handles.refetchMore().then(
            () => 'resolved',
            (error: Error) => `rejected: ${error.message}`,
          );
          await until(() =>
            expect([outcome, view.text()]).toEqual([
              'resolved',
              'one by Ada;error: tactiql: Todo id "t2" is not there any more: App_DetailsQuery asked for it again by its key and the server answered null.;',
            ]),
          );
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );

    // A8 checks the same on Graphcache, and more.
    it.skipIf(cache === 'Graphcache')(
      'A6 a mutation changes what a row\'s own query shows: both queries update (README: "A mutation whose result is this todo updates both queries")',
      async () => {
        const server = createServer();
        const client = server.client(cache);
        const log = requestLog(client);
        const view = await mount(client, 'List');
        try {
          await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
          await settle();
          await exports.handles.setAuthor('t1', 'Barbara');
          await until(() => expect(view.text()).toBe('one by Barbara;two by Grace;'));
          await tasks(10);
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      "A9 startQuery(todo, { partial: true }): errorsOf(more) lists a field's error in field names, isStale(more) is false, a refetch replaces both",
      async () => {
        const server = createServer();
        server.notesFail.add('t2');
        const view = await mount(server.client(cache), 'Pick', { id: 't1', show: 'noted' });
        try {
          await until(() => expect(view.text()).toBe('one: note of t1;'));
          view.show('Pick', { id: 't2', show: 'noted' });
          await until(() => expect(view.text()).toBe('two: no note (node.note: No note for t2);'));
          server.notesFail.delete('t2');
          await exports.handles.refetchNoted();
          await until(() => expect(view.text()).toBe('two: note of t2;'));
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );

    it(
      'A10 startQuery(todo, { requestPolicy }) takes the query options: a remount follows network-only, cache-first reads the cache',
      async () => {
        const server = createServer();
        const sent = (name: string) => server.requests.filter((request) => request.operation === name).length;
        const view = await mount(server.client(cache), 'Pick', { id: 't1', show: 'fresh' });
        try {
          await until(() => expect(view.text()).toBe('one by Ada;'));
          view.show('Pick', { id: 't1', show: 'details' });
          await until(() => expect(view.text()).toBe('one by Ada;'));
          await tasks(10);
          // Graphcache has what Details reads of t1 from Fresh's answer: a cache-first mount reads it.
          const details = cache === 'Graphcache' ? 0 : 1;
          expect([sent('App_FreshQuery'), sent('App_DetailsQuery')]).toEqual([1, details]);
          view.show('Pick', { id: 't1', show: 'none' });
          await until(() => expect(view.text()).toBe('one;'));
          view.show('Pick', { id: 't1', show: 'fresh' });
          await until(() => expect(sent('App_FreshQuery')).toBe(2));
          await until(() => expect(view.text()).toBe('one by Ada;'));
          view.show('Pick', { id: 't1', show: 'none' });
          await until(() => expect(view.text()).toBe('one;'));
          view.show('Pick', { id: 't1', show: 'details' });
          await until(() => expect(view.text()).toBe('one by Ada;'));
          await tasks(10);
          expect([sent('App_FreshQuery'), sent('App_DetailsQuery')]).toEqual([2, details]);
        } finally {
          view.unmount();
        }
      },
      compileLimit(1),
    );

    // urql's document cache lets go of every result of the mutation's types: a row that mounts again asks for it there.
    it.skipIf(cache === 'document cache')(
      'A8 rows that mount again after a mutation the refetch rule leaves them alone for: nothing is asked (no `stale: patch`)',
      async () => {
        const server = createServer();
        const client = server.client(cache);
        const log = requestLog(client);
        const view = await mount(client, 'List');
        try {
          await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
          await settle();
          // t1's author: its result carries every field t1's row shows of it, and t2's row holds none of its objects.
          expect(await exports.handles.setAuthor('t1', 'Barbara')).toBe('Barbara');
          await until(() => expect(view.text()).toBe('one by Barbara;two by Grace;'));
          await tasks(10);
          view.show('Selected', { id: 't1' });
          await until(() => expect(view.text()).toBe('one by Barbara;'));
          log.clear();
          const before = details(server).length;
          view.show('List');
          await until(() => expect(view.text()).toBe('one by Barbara;two by Grace;'));
          await tasks(20);
          expect(details(server).slice(before), log.lines.join(' | ')).toEqual([]);
        } finally {
          log.stop();
          view.unmount();
        }
      },
      compileLimit(1),
    );

    /**
     * Two optimistic inserts, the second settles first: each new row is asked once, by the key
     * the server gave it, and nothing waits. The test lets the second insert's answer go, waits
     * until the list's refetch shows both new rows (the server ran both mutations) while the
     * first insert's row still waits, and only then lets the first answer go.
     */
    const twoInserts = async (client: Client) => {
      const { waitingForKeys } = await import('../src/again.ts');
      const holds = [gate(), gate()];
      let adds = 0;
      server.hold = (request) => (/addTodo/i.test(request.operation) ? holds[adds++]!.promise : undefined);
      const log = requestLog(client);
      const view = await mount(client, 'List');
      try {
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;'));
        await settle();
        log.clear();
        const asked = details(server).length;
        const first = exports.handles.add('three').then(
          () => 'ok',
          () => 'failed',
        );
        const second = exports.handles.add('four').then(
          () => 'ok',
          () => 'failed',
        );
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;waiting;waiting;'));
        holds[1]!.release();
        expect(await second).toBe('ok');
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;three by Linus;four by Linus;waiting;'));
        await tasks(20);
        holds[0]!.release();
        expect(await first).toBe('ok');
        await until(() => expect(view.text()).toBe('one by Ada;two by Grace;three by Linus;four by Linus;'));
        await tasks(20);
        expect(waitingForKeys()).toBe(0);
        expect(details(server).some((line) => /temporary/.test(line))).toBe(false);
        // Each new row asked once, by the key the server gave it; the rows already shown, never.
        expect(details(server).slice(asked).sort(), log.lines.join(' | ')).toEqual([
          'App_DetailsQuery(n1)',
          'App_DetailsQuery(n2)',
        ]);
      } finally {
        holds.forEach((hold) => hold.release());
        view.unmount();
      }
    };
    let server: ReturnType<typeof createServer>;
    if (cache === 'Graphcache') {
      // graphcache-pending-mutation-reask.test.ts pins the cause, urql and Graphcache alone.
      it.fails(
        "A7 two optimistic inserts, the second settles first: Graphcache takes the first insert's todo for one it has not seen (the list showed it from a layer behind that pending insert, which its count of links skips) and asks the other rows again, the second new row too",
        async () => {
          server = createServer();
          await twoInserts(server.client(cache));
        },
        compileLimit(1),
      );
      it(
        'A7 two optimistic inserts, the second settles first, with an empty Graphcache updater for addTodo: each new row is asked once, by the key the server gave it, and nothing waits (README: "an updater for the mutation, even an empty one")',
        async () => {
          server = createServer();
          await twoInserts(server.client(cache, { updates: { Mutation: { addTodo: () => {} } } }));
        },
        compileLimit(1),
      );
    } else {
      it(
        'A7 two optimistic inserts, the second settles first: each new row is asked once, by the key the server gave it, and nothing waits',
        async () => {
          server = createServer();
          await twoInserts(server.client(cache));
        },
        compileLimit(1),
      );
    }
  });
});
