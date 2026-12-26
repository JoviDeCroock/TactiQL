/**
 * What urql (6.0.4) does with a response in parts, with no tactiql in between: pinned, so that
 * a change upstream shows here first. graphql-js 17.1 behind a multipart `Response`.
 */
import { gql, type OperationResult } from '@urql/core';
import { pipe, subscribe } from 'wonka';
import { describe, expect, it } from 'vitest';
import { createDeferServer, gate } from './incremental.ts';

const query = gql`
  query TodoPageQuery($id: ID!) {
    todo(id: $id) {
      id
      text
      ...Comments_todo @defer(label: "TodoPage_Comments")
    }
  }
  fragment Comments_todo on Todo {
    comments(first: 20) {
      id
      body
    }
    id
  }
`;

/** Every result a reader gets, copied as it arrives (urql hands out the same object again, changed). */
function read(client: ReturnType<ReturnType<typeof createDeferServer>['client']>, variables = { id: 't1' }) {
  const seen: {
    data: unknown;
    hasNext: boolean | undefined;
    stale: boolean;
    errors: string[];
    result: OperationResult;
  }[] = [];
  const subscription = pipe(
    client.query(query, variables),
    subscribe(
      (result) =>
        void seen.push({
          data: structuredClone(result.data),
          hasNext: result.hasNext,
          stale: result.stale,
          errors: result.error?.graphQLErrors.map((error) => error.message) ?? [],
          result,
        }),
    ),
  );
  return { seen, stop: () => subscription.unsubscribe() };
}

const until = async (check: () => boolean) => {
  while (!check()) await new Promise((resolve) => setTimeout(resolve, 1));
};

describe('urql and a response in parts (graphql-js 17.1 behind multipart/mixed)', () => {
  it.each(['incremental', 'legacy'] as const)(
    '%s: the first payload comes with hasNext: true, the part merged into a new todo with hasNext: false',
    async (format) => {
      const server = createDeferServer({ format });
      const held = gate();
      server.hold = () => held.promise;
      const { seen, stop } = read(server.client());
      await until(() => seen.length === 1);
      expect(seen[0]).toMatchObject({ data: { todo: { __typename: 'Todo', id: 't1', text: 'first' } }, hasNext: true });
      held.release();
      await until(() => seen.length === 2);
      expect(seen[1]).toMatchObject({
        data: { todo: { id: 't1', text: 'first', comments: [{ id: 'c1', body: 'hello' }] } },
        hasNext: false,
      });
      // Only the objects on the part's path are new.
      expect(seen[1]!.result.data.todo).not.toBe(seen[0]!.result.data.todo);
      expect(server.requests).toHaveLength(1);
      stop();
    },
  );

  it('a server that never splits: one result, the deferred fields in it, no hasNext', async () => {
    const server = createDeferServer({ format: 'single' });
    const { seen, stop } = read(server.client());
    await until(() => seen.length === 1);
    expect(seen[0]).toMatchObject({ data: { todo: { comments: [{ id: 'c1' }] } } });
    expect(seen[0]!.hasNext).toBeFalsy();
    stop();
  });

  it('incremental: a part that fails as a whole comes as completed[].errors, which urql drops: the response ends without the part and without an error', async () => {
    const server = createDeferServer();
    server.failComments = () => true;
    const { seen, stop } = read(server.client());
    await until(() => seen.at(-1)?.hasNext === false);
    expect(server.payloads[0]!.at(-1)).toMatchObject({
      completed: [{ id: '0', errors: [{ message: 'the comments of t1 failed', path: ['todo', 'comments'] }] }],
    });
    expect(seen.at(-1)!.data).toEqual({ todo: { __typename: 'Todo', id: 't1', text: 'first' } });
    expect(seen.at(-1)!.errors).toEqual([]);
    stop();
  });

  it('legacy: a part that fails as a whole comes as incremental[].errors with data null: urql keeps the error', async () => {
    const server = createDeferServer({ format: 'legacy' });
    server.failComments = () => true;
    const { seen, stop } = read(server.client());
    await until(() => seen.at(-1)?.hasNext === false);
    expect(seen.at(-1)!.errors).toEqual(['the comments of t1 failed']);
    stop();
  });

  it('a stream cut after the first payload: urql ends it with hasNext: false and the data it had', async () => {
    const server = createDeferServer();
    server.cutAfter = () => 1;
    const { seen, stop } = read(server.client());
    await until(() => seen.at(-1)?.hasNext === false);
    expect(seen.map((result) => result.hasNext)).toEqual([true, false]);
    expect(seen.at(-1)!.data).toEqual({ todo: { __typename: 'Todo', id: 't1', text: 'first' } });
    stop();
  });

  it('the document cache keeps the first payload of a stream torn down midway: a later cache-first read gets it as a hit, hasNext: true, and sends nothing', async () => {
    const server = createDeferServer();
    const held = gate();
    server.hold = () => held.promise;
    const client = server.client();
    const first = read(client);
    await until(() => first.seen.length === 1);
    first.stop();
    const second = read(client);
    await until(() => second.seen.length === 1);
    expect(second.seen[0]).toMatchObject({ hasNext: true, data: { todo: { text: 'first' } } });
    expect(second.seen[0]!.result.operation.context.meta?.cacheOutcome).toBe('hit');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.requests).toHaveLength(1);
    expect(second.seen).toHaveLength(1);
    held.release();
    second.stop();
  });
});
