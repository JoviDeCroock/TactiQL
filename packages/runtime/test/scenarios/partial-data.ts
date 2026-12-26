/**
 * Answers with partial data or with neither data nor errors: a first load or a first page goes to the
 * error boundary, a refresh keeps what is on screen, and `partial: true` shows what came with
 * `errorsOf` naming the errors. Run by `suite.ts`.
 */
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { expect } from 'vitest';
import { createServer, removeMutation, sleep, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function partialData(suite: ScenariosSuite): void {
  const { view, h, it, errorsOf, startMutation, refetch, firstText, app, seen, Todos, Feed, start } = suite;
  it('a first load with partial data throws to the error boundary, naming the operation and the field', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Todos, { limit: 3 }));
    await until(() =>
      expect(view.text()).toBe('error: TodosQuery failed at todos.0.text: Text resolver failed (and 1 more error)'),
    );
  });

  // A response with neither data nor errors (`{ "data": null }`): never handed out as data.
  const emptyFirst = (server: ReturnType<typeof createServer>, count: { left: number }) =>
    new Client({
      url: 'http://localhost/graphql',
      exchanges: [cacheExchange, fetchExchange],
      preferGetMethod: false,
      fetch: async (...args: Parameters<typeof fetch>) => {
        const body = JSON.parse(String(args[1]?.body)) as { operationName: string };
        if (body.operationName === 'TodosQuery' && count.left > 0) {
          count.left--;
          return Response.json({ data: null });
        }
        return server.fetch(...args);
      },
    });

  it('a first load answered with neither data nor errors throws to the error boundary', async () => {
    const server = createServer();
    const count = { left: Number.POSITIVE_INFINITY };
    view.render(app(emptyFirst(server, count), h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('error: TodosQuery failed: The response has neither data nor errors.'));
    count.left = 0;
    view.reset();
    await until(() => expect(view.text()).toBe('t1,t2'));
  });

  it('a refresh answered with neither data nor errors keeps what is on screen', async () => {
    const server = createServer();
    const count = { left: 0 };
    view.render(app(emptyFirst(server, count), h(Todos, { limit: 2 })));
    await until(() => expect(view.text()).toBe('t1,t2'));
    count.left = 1;
    server.revise('!');
    await refetch(seen.query).catch(() => undefined);
    await sleep(30);
    expect(view.text()).toBe('t1,t2');
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1!,t2!'));
  });

  it('a first load with partial data shows it with `partial: true`, and errorsOf returns its errors', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Todos, { limit: 3, partial: true }));
    await until(() => expect(view.text()).toBe(',t2,'));
    expect(errorsOf(seen.query).map((error) => [error.message, error.path])).toEqual([
      ['Text resolver failed', ['todos', 0, 'text']],
      ['Text resolver failed', ['todos', 2, 'text']],
    ]);
    // A refresh that fails keeps the data and its errors; one that succeeds clears them.
    server.fail = 1;
    await expect(refetch(seen.query)).rejects.toThrow('TodosQuery failed: The server is down');
    expect(errorsOf(seen.query)).toHaveLength(2);
    server.partialFailure = false;
    await refetch(seen.query);
    await until(() => expect(view.text()).toBe('t1,t2,t3'));
    expect(errorsOf(seen.query)).toEqual([]);
  });

  it("a mutation that rejects with partial data refetches the queries of its types (urql's document cache)", async () => {
    const server = createServer();
    server.mutationTextFailure = true;
    let remove!: () => Promise<unknown>;
    const artifact = {
      ...removeMutation,
      document: 'mutation RemoveMutation($id: ID!) { removeTodo(id: $id) { __typename id text } }',
    };
    function Remover() {
      const mutate = startMutation();
      remove = () => mutate(artifact, 'removeTodo', { id: 't1' });
      return null;
    }
    start(server, [h(Todos, { key: 'q', limit: 2 }), h(Remover, { key: 'm' })]);
    await until(() => expect(view.text()).toBe('t1,t2'));
    server.requests.length = 0;
    await expect(remove()).rejects.toThrow('Mutation text failed');
    await until(() => expect(view.text()).toBe('t2,t3'));
    expect(server.requests.map((request) => request.operation)).toEqual(['RemoveMutation', 'TodosQuery']);
  });

  it('a first page with partial data throws to the error boundary, like a query', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Feed, null));
    await until(() =>
      expect(view.text()).toBe(`error: Feed_feedPagesQuery failed at ${firstText}: Text resolver failed`),
    );
  });

  it('a later page with partial data is a page that failed', async () => {
    const server = createServer();
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toBe('t1,t2 +'));
    server.partialFailure = true;
    server.todos[2] = { ...server.todos[2]!, text: 't3' };
    server.todos[0] = server.todos[2]!;
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe('t1,t2 + !'));
  });

  it('pages with partial data show with `partial: true`, and errorsOf returns their errors', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Feed, { partial: true }));
    await until(() => expect(view.text()).toBe(',t2 +'));
    await seen.feed!.loadMore();
    await until(() => expect(view.text()).toBe(',t2,,t4 +'));
    expect(errorsOf(seen.feed).map((error) => error.path?.join('.'))).toEqual([firstText, firstText]);
  });

  it('a first page without data goes to the error boundary', async () => {
    const server = createServer();
    server.fail = 1;
    start(server, h(Feed, null));
    await until(() => expect(view.text()).toContain('error: Feed_feedPagesQuery failed: The server is down'));
  });
}
