/**
 * Definitions run from outside a component and then rendered, against a real GraphQL
 * executor behind urql's document cache. The same scenarios run in React and Preact
 * (`react-pages.test.ts`, `preact-pages.test.ts`).
 */
import { Client, cacheExchange, fetchExchange, mapExchange, type RequestPolicy } from '@urql/core';
import { afterEach, expect, it, vi } from 'vitest';
import { connect, type CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { createServer, until, type Bindings, type View } from './scenarios.ts';

interface Todo {
  id: string;
  text: string;
}

/** What the compiler makes of `export const todos = defineQuery((query, limit: number) => query.todos({ limit }))`, read for `text`. */
const todos: CompiledDefinition = {
  artifact: {
    kind: 'query',
    name: 'queries_todosQuery',
    id: 'queries_todosQuery',
    document: 'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  } satisfies OperationArtifact,
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

export function connectScenarios(view: View, bindings: Bindings): void {
  const { h, Suspense, Boundary } = view;
  const startQuery = bindings.startQuery as (definition: CompiledDefinition, arg: unknown, options?: object) => Todo[];

  let fallbacks = 0;
  const Fallback = () => {
    fallbacks++;
    return h('p', null, 'Loading');
  };
  const app = (client: Client, child: unknown) =>
    h(bindings.Provider, { value: client }, h(Boundary, null, h(Suspense, { fallback: h(Fallback, null) }, child)));

  function List({ limit, policy }: { limit: number; policy?: string }) {
    const list = startQuery(todos, limit, policy ? { requestPolicy: policy } : undefined);
    return h('p', null, list.map((todo) => todo.text).join(' '));
  }

  /** A client whose every query operation's request key is recorded. */
  const recorded = (server: ReturnType<typeof createServer>) => {
    const keys: number[] = [];
    const client = server.client(true, [
      mapExchange({ onOperation: (operation) => void (operation.kind === 'query' && keys.push(operation.key)) }),
    ]);
    return { client, keys };
  };

  // Each test takes its own limit: @urql/preact keeps suspended queries by request key across clients.
  let limit = 200;
  afterEach(() => {
    view.unmount();
    fallbacks = 0;
  });

  it.each(['cache-first', 'network-only', 'cache-and-network'])(
    'renders a preloaded definition (%s) with one request and no fallback',
    async (policy) => {
      const server = createServer();
      const { client, keys } = recorded(server);
      const api = connect(client);
      const arg = ++limit;
      await api.preload(todos, arg);
      expect(server.requests).toEqual([{ operation: 'queries_todosQuery', variables: { limit: arg } }]);
      view.render(app(client, h(List, { limit: arg, policy })));
      await until(() => expect(view.text()).toBe('t1 t2 t3 t4 t5 t6 t7'));
      expect(fallbacks).toBe(0);
      // A preload and a render ask for the same request: the same key.
      expect(new Set(keys).size).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(server.requests.length).toBe(1);
    },
  );

  it('uses a preload whose argument is built in another order or with undefined members: one request, no warning', async () => {
    const server = createServer();
    const client = server.client();
    const arg = ++limit;
    // The argument object is the variables, as for `defineQuery((query, vars: { limit: number }) => query.todos(vars))`.
    const loose: CompiledDefinition = { ...todos, variables: (vars) => [{ ...(vars as object) }, vars] };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await connect(client).preload(loose, { more: undefined, limit: arg });
      function Loose() {
        const list = startQuery(loose, { limit: arg }) as Todo[];
        return h('p', null, list.map((todo) => todo.text).join(' '));
      }
      view.render(app(client, h(Loose, null)));
      await until(() => expect(view.text()).toBe('t1 t2 t3 t4 t5 t6 t7'));
      expect(server.requests.length).toBe(1);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('warns in development when a render asks for other variables than a preload made moments before', async () => {
    const server = createServer();
    const client = server.client();
    const arg = ++limit;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await connect(client).preload(todos, arg);
      view.render(app(client, h(List, { limit: arg + 1000 })));
      await until(() => expect(server.requests.length).toBe(2));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(
        /^tactiql: queries_todosQuery renders with another value of \$limit than a preload of it \d+ ms before that nothing has used: this render sends a second request\./,
      );
      // The names, not the values: a value may be a visitor's token, and a server's console is its logs.
      expect(warn.mock.calls[0]![0]).not.toContain(`${arg + 1000}`);
      expect(warn.mock.calls[0]![0]).not.toContain('{"limit"');
    } finally {
      warn.mockRestore();
    }
  });

  it('uses a preload once: the next mount with network-only requests again', async () => {
    const server = createServer();
    const client = server.client();
    const arg = ++limit;
    await connect(client).preload(todos, arg);
    view.render(app(client, h(List, { key: 'a', limit: arg, policy: 'network-only' })));
    await until(() => expect(view.text()).toBe('t1 t2 t3 t4 t5 t6 t7'));
    expect(server.requests.length).toBe(1);
    view.render(app(client, h(List, { key: 'b', limit: arg, policy: 'network-only' })));
    await until(() => expect(server.requests.length).toBe(2));
  });

  it('does not keep a failed preload: the render requests again and shows the data', async () => {
    const server = createServer();
    server.fail = 1;
    const client = server.client();
    const arg = ++limit;
    // Never rejects.
    await expect(connect(client).preload(todos, arg)).resolves.toBeUndefined();
    view.render(app(client, h(List, { limit: arg })));
    await until(() => expect(view.text()).toBe('t1 t2 t3 t4 t5 t6 t7'));
    expect(server.requests.length).toBe(2);
  });

  it('does not request what the cache has when preloading', async () => {
    const server = createServer();
    const client = server.client();
    const arg = ++limit;
    view.render(app(client, h(List, { limit: arg })));
    await until(() => expect(view.text()).toBe('t1 t2 t3 t4 t5 t6 t7'));
    await connect(client).preload(todos, arg);
    expect(server.requests.length).toBe(1);
  });

  /** Waits until the view shows this text, then 30 ms: a late request is there for the caller to count. */
  const settles = async (text: string) => {
    await until(() => expect(view.text()).toBe(text));
    await new Promise((resolve) => setTimeout(resolve, 30));
  };

  it.each(['network-only', 'cache-and-network'])(
    'uses a preload the cache answered for the first %s render',
    async (policy) => {
      const server = createServer();
      const client = server.client();
      const api = connect(client);
      const arg = ++limit;
      await api.fetch(todos, arg);
      await api.preload(todos, arg);
      expect(server.requests.length).toBe(1);
      server.revise('!');
      view.render(app(client, h(List, { limit: arg, policy })));
      await settles('t1 t2 t3 t4 t5 t6 t7');
      expect(server.requests.length).toBe(1);
      expect(fallbacks).toBe(0);
    },
  );

  it.each(['network-only', 'cache-and-network'] as const)(
    'uses a preload when %s is the client default rather than the call',
    async (policy) => {
      const server = createServer();
      const client = new Client({
        url: 'http://localhost/graphql',
        exchanges: [cacheExchange, fetchExchange],
        requestPolicy: policy as RequestPolicy,
        fetch: server.fetch,
        preferGetMethod: false,
      });
      const arg = ++limit;
      await connect(client).preload(todos, arg);
      server.revise('!');
      view.render(app(client, h(List, { limit: arg })));
      await settles('t1 t2 t3 t4 t5 t6 t7');
      expect(server.requests.length).toBe(1);
      expect(fallbacks).toBe(0);
    },
  );

  it.each(['cache-first', 'network-only', 'cache-and-network'])(
    'does not keep a preload with partial data and errors: a %s render asks again',
    async (policy) => {
      const server = createServer();
      server.partialFailure = true;
      const client = server.client();
      const arg = ++limit;
      await connect(client).preload(todos, arg);
      server.partialFailure = false;
      view.render(app(client, h(List, { limit: arg, policy })));
      await settles('t1 t2 t3 t4 t5 t6 t7');
      // React's Suspense asks twice on a network-only first load: at least once more.
      expect(server.requests.length).toBeGreaterThan(1);
    },
  );

  it('uses a preload once per preload: going back to it later follows network-only', async () => {
    const server = createServer();
    const client = server.client();
    const a = ++limit;
    const b = ++limit;
    await connect(client).preload(todos, a);
    view.render(app(client, h(List, { limit: a, policy: 'network-only' })));
    await settles('t1 t2 t3 t4 t5 t6 t7');
    server.revise('!');
    view.render(app(client, h(List, { limit: b, policy: 'network-only' })));
    await settles('t1! t2! t3! t4! t5! t6! t7!');
    expect(server.requests.filter((request) => request.variables.limit === a).length).toBe(1);
    const before = server.requests.length;
    server.revise('?');
    view.render(app(client, h(List, { limit: a, policy: 'network-only' })));
    await settles('t1? t2? t3? t4? t5? t6? t7?');
    expect(server.requests.slice(before).map((request) => request.variables.limit)).toContain(a);
  });

  it('uses a preload on the client it was made on: another Provider client requests', async () => {
    const a = createServer();
    const b = createServer();
    const first = a.client();
    const second = b.client();
    const arg = ++limit;
    b.revise('!');
    await connect(second).fetch(todos, arg);
    await connect(first).preload(todos, arg);
    view.render(app(first, h(List, { limit: arg, policy: 'network-only' })));
    await settles('t1 t2 t3 t4 t5 t6 t7');
    b.revise('?');
    // The same call site, now under the other client: its preload override does not carry over.
    view.render(app(second, h(List, { limit: arg, policy: 'network-only' })));
    await settles('t1? t2? t3? t4? t5? t6? t7?');
    expect(b.requests.length).toBeGreaterThan(1);
  });

  it('uses a preload once whatever the policy: after a cache-first render, network-only requests again', async () => {
    const server = createServer();
    const client = server.client();
    const arg = ++limit;
    await connect(client).preload(todos, arg);
    view.render(app(client, h(List, { key: 'a', limit: arg, policy: 'cache-first' })));
    await settles('t1 t2 t3 t4 t5 t6 t7');
    view.unmount();
    server.revise('!');
    view.render(app(client, h(List, { key: 'b', limit: arg, policy: 'network-only' })));
    // Shows what the server has now: the first render used the preload.
    await settles('t1! t2! t3! t4! t5! t6! t7!');
  });

  it('asks again after a preload that failed without data, when the cache holds an older partial result', async () => {
    const server = createServer();
    const client = server.client();
    const api = connect(client);
    const arg = ++limit;
    server.partialFailure = true;
    await api.preload(todos, arg);
    server.partialFailure = false;
    server.fail = 1;
    await api.preload(todos, arg);
    view.render(app(client, h(List, { limit: arg, policy: 'cache-first' })));
    await settles('t1 t2 t3 t4 t5 t6 t7');
    expect(server.requests.length).toBeGreaterThan(2);
  });

  it('preloads a definition whose default throws without throwing: the render throws it to the boundary', async () => {
    const server = createServer();
    const client = server.client();
    const api = connect(client);
    const throwing: CompiledDefinition = {
      ...todos,
      variables: () => {
        throw new Error('no limit preference');
      },
    };
    let preload: Promise<void> | undefined;
    expect(() => (preload = api.preload(throwing, undefined))).not.toThrow();
    await expect(preload).resolves.toBeUndefined();
    let fetched: Promise<unknown> | undefined;
    expect(() => (fetched = api.fetch(throwing, undefined))).not.toThrow();
    await expect(fetched).rejects.toThrow('no limit preference');
    function Throwing() {
      const list = (bindings.startQuery as (definition: CompiledDefinition, arg: unknown) => Todo[])(
        throwing,
        undefined,
      );
      return h('p', null, list.length);
    }
    const error = console.error;
    console.error = () => {};
    try {
      view.render(app(client, h(Throwing, null)));
      await until(() => expect(view.text()).toBe('error: no limit preference'));
    } finally {
      console.error = error;
    }
    expect(server.requests.length).toBe(0);
  });

  it('throws when a preload is called while rendering, in development', async () => {
    const server = createServer();
    const client = server.client();
    const arg = ++limit;
    function Preloads() {
      void connect(client).preload(todos, arg);
      return h('p', null, 'rendered');
    }
    const error = console.error;
    console.error = () => {};
    try {
      view.render(app(client, h(Preloads, null)));
      await until(() => expect(view.text()).toMatch(/^error: tactiql: preload\(\) was called while rendering/));
    } finally {
      console.error = error;
    }
    // No request count: React's development build calls a component that threw once more,
    // outside rendering, to describe its stack.
  });
}
