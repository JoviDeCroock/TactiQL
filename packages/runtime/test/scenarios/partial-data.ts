/**
 * Answers with partial data: a first load or a first page goes to the error boundary, and `partial: true`
 * shows what came with `errorsOf` naming the errors. Run by `suite.ts`.
 */
import { expect } from 'vitest';
import { createServer, removeMutation, until } from '../scenarios.ts';
import type { ScenariosSuite } from './suite.ts';

export function partialData(suite: ScenariosSuite): void {
  const { view, h, it, errorsOf, startMutation, refetch, firstText, seen, Todos, Feed, start } = suite;
  it('a first load with partial data throws to the error boundary, naming the operation and the field', async () => {
    const server = createServer();
    server.partialFailure = true;
    start(server, h(Todos, { limit: 3 }));
    await until(() =>
      expect(view.text()).toBe('error: TodosQuery failed at todos.0.text: Text resolver failed (and 1 more error)'),
    );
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
