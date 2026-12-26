/**
 * A query on screen: `refetch` keeps its data and resolves once the fresh data is in, readers of one
 * query share its request under one or several boundaries, with a cache or without, and urql's context
 * follows the request policy. Run by `suite.ts`.
 */
import type { CombinedError } from '@urql/core';
import { expect } from 'vitest';
import { createServer, gate, quiet, sleep, type Todo, todosQuery, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function queries(suite: ScenariosSuite): void {
  const { view, h, it, startQuery, refetch, app, seen, Todos, start, boundary } = suite;
  it('refetch keeps the data on screen, shows the fresh data, and resolves once it is in', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const before = suite.fallbacks;
    server.revise('!');
    const held = gate();
    server.hold = () => held.promise;
    const asked = server.requests.length;
    const done = refetch(seen.query);
    // The answer is held until the test has looked: the request is out, the data stays.
    await until(() => expect(server.requests.length).toBe(asked + 1));
    await sleep(10);
    expect(view.text()).toBe('t1,t2');
    held.release();
    await done;
    await until(() => expect(view.text()).toBe('t1!,t2!'));
    expect(suite.fallbacks).toBe(before);
    view.unmount();
  });

  it('a failed refetch rejects with a QueryError (a CombinedError) and keeps the UI mounted', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.fail = 1;
    const error = await refetch(seen.query).then(
      () => undefined,
      (reason: CombinedError) => reason,
    );
    expect(error?.name).toBe('QueryError');
    expect(error?.message).toContain('The server is down');
    await sleep(20);
    expect(view.text()).toBe('t1,t2');
    // And it recovers on the next refetch.
    server.revise('?');
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1?,t2?'));
    view.unmount();
  });

  it('refetch from an earlier render refreshes the request on screen now', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { limit: 1 }));
    await until(() => expect(view.text()).toBe('t1'));
    const earlier = seen.query;
    view.render(app(client, h(Todos, { limit: 3 })));
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    server.requests.length = 0;
    server.revise('*');
    await refetch(earlier);
    expect(server.requests.map((request) => request.variables)).toEqual([{ limit: 3 }]);
    await until(() => expect(view.text()).toBe('t1*,t2*,t3*'));
    view.unmount();
  });

  it('two refetches of a request in flight share it', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.requests.length = 0;
    server.delay = () => 20;
    await Promise.all([refetch(seen.query), refetch(seen.query)]);
    expect(server.requests).toHaveLength(1);
    view.unmount();
  });

  // Two components reading the same query: a custom hook such as `useViewer()` called in
  // both, or two instances of one component. They share one request and both render.

  it('mounts two readers of one query under one Suspense boundary', async () => {
    const server = createServer();
    start(server, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts two readers of one query under separate Suspense boundaries', async () => {
    const server = createServer();
    start(server, [boundary('a', h(Todos, { limit: 2 })), boundary('b', h(Todos, { limit: 2 }))]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts three readers of one query', async () => {
    const server = createServer();
    start(server, [
      h(Todos, { key: 'a', limit: 2 }),
      boundary('b', h(Todos, { limit: 2 })),
      h(Todos, { key: 'c', limit: 2 }),
    ]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts readers of one query with different variables side by side', async () => {
    const server = createServer();
    start(server, [
      h(Todos, { key: 'a', limit: 2 }),
      h(Todos, { key: 'b', limit: 3 }),
      h(Todos, { key: 'c', limit: 2 }),
    ]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2,t3t1,t2'));
    expect(server.responses).toBe(2);
  });

  it('mounts a reader of a query inside a component that reads it too', async () => {
    const server = createServer();
    function Outer() {
      const query = startQuery(todosQuery, { limit: 2 });
      return h('div', null, h('p', null, query.todos.length), h(Todos, { limit: 2 }));
    }
    start(server, h(Outer, null));
    await until(() => expect(view.text()).toBe('2t1,t2'));
    expect(server.responses).toBe(1);
  });

  it('mounts two readers of one query with a client without a cache', async () => {
    const server = createServer();
    view.render(app(server.client(false), [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]));
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    await sleep(50);
    expect(view.text()).toBe('t1,t2t1,t2');
  });

  it('mounts three readers of one query with a client without a cache under separate boundaries', async () => {
    const server = createServer();
    const readers = ['a', 'b', 'c'].map((key) => boundary(key, h(Todos, { limit: 2 })));
    view.render(app(server.client(false), readers));
    await until(() => expect(view.text()).toBe('t1,t2t1,t2t1,t2'));
    await sleep(50);
    const mounted = server.requests.length;
    await until(() => expect(view.text()).toBe('t1,t2t1,t2t1,t2'));
    await quiet();
    expect(view.text()).toBe('t1,t2t1,t2t1,t2');
    expect(server.requests).toHaveLength(mounted);
    // Without a cache each hook that subscribes sends the request once more; none repeats.
    expect(mounted).toBeLessThanOrEqual(readers.length + 1);
  });

  it('refetches two mounted readers of one query with one request', async () => {
    const server = createServer();
    start(server, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]);
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    server.revise('!');
    server.requests.length = 0;
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1!,t2!t1!,t2!'));
    expect(server.requests).toHaveLength(1);
  });

  it('refreshes two readers of one query mounted in sequence from a shared request', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { key: 'a', limit: 2 }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    const target = seen.query;
    view.render(app(client, [h(Todos, { key: 'a', limit: 2 }), h(Todos, { key: 'b', limit: 2 })]));
    await until(() => expect(view.text()).toBe('t1,t2t1,t2'));
    await quiet();
    expect(server.responses).toBe(1);
    server.revise('!');
    server.requests.length = 0;
    await refetch(target);
    await until(() => expect(view.text()).toBe('t1!,t2!t1!,t2!'));
    expect(server.requests).toHaveLength(1);
  });

  it('a reader that unmounts while loading leaves nothing behind for a reader under another client', async () => {
    const before = createServer();
    before.delay = () => 30;
    start(before, h(Todos, { limit: 2 }));
    await until(() => expect(before.requests).toHaveLength(1));
    view.unmount();
    const after = createServer();
    after.revise('!');
    start(after, h(Todos, { limit: 2 }));
    await until(() => expect(view.text()).toBe('t1!,t2!'));
    await sleep(50);
    expect(view.text()).toBe('t1!,t2!');
    after.revise('?');
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1?,t2?'));
  });

  it('keeps one urql context per request policy, and passes the policy on', async () => {
    const server = createServer();
    const client = start(server, h(Todos, { limit: 2, policy: 'network-only' }));
    await until(() => expect(view.text()).toBe('t1,t2'));
    // A mount sends the request once, network-only too: the component mounts with the result
    // its render waited for (the guide, Request policies).
    await quiet();
    expect(server.requests).toHaveLength(1);
    const requests = server.requests.length;
    // Rendering again with the same policy does not start the query over.
    view.render(app(client, h(Todos, { limit: 2, policy: 'network-only' })));
    await quiet();
    expect(server.requests.length).toBe(requests);
    view.unmount();
  });

  it('refetch explains what it takes, and that it must not run while rendering', async () => {
    const server = createServer();
    start(server, h(Todos, { limit: 1 }));
    await until(() => expect(view.text()).toBe('t1'));
    const query = seen.query as { todos: Todo[] };
    expect(() => refetch({ ...query })).toThrow(
      /takes what startQuery\(\) or startPages\(\) returned[\s\S]*onRefresh prop/,
    );
    expect(() => refetch(query.todos)).toThrow(/takes what startQuery\(\)/);
    view.unmount();

    function Rendering() {
      const data = startQuery(todosQuery, { limit: 1 });
      void refetch(data);
      return null;
    }
    start(server, h(Rendering, null));
    await until(() => expect(view.text()).toMatch(/^error: .*while rendering/));
    view.unmount();
  });
}
