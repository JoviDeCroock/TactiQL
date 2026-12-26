/** The live queries the tests of `api.live()` run (`live*.test.ts`): todos under a limit, compiled as the compiler writes them. */
import { mapExchange } from '@urql/core';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import type { createServer } from './scenarios.ts';

export interface Todo {
  id: string;
  text: string | null;
}

export const artifact: OperationArtifact = {
  kind: 'query',
  name: 'queries_todosQuery',
  id: 'queries_todosQuery',
  document: 'query queries_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};

/** `defineQuery((query, limit: number) => query.todos({ limit }))`, read for `text`. */
export const todos: CompiledDefinition = {
  artifact,
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

/** `defineQuery((query, limit: number | null) => (limit ? query.todos({ limit }) : null))`: nothing is sent without a limit. */
export const maybe: CompiledDefinition = {
  artifact: {
    ...artifact,
    name: 'queries_maybeQuery',
    id: 'queries_maybeQuery',
    document:
      'query queries_maybeQuery($limit: Int, $on: Boolean!) { todos_1: todos(limit: $limit) @include(if: $on) { __typename id text } }',
    skip: { root: 'Query', unless: [['on']] },
    guards: ['on'],
  },
  arity: 1,
  variables: (limit) => [{ limit, on: !!limit }, limit],
  read: (data, limit) => (limit ? (data as { todos_1: Todo[] }).todos_1 : null),
};

export const texts = (list: unknown) => (list as Todo[] | undefined)?.map((todo) => todo.text).join(' ');
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A client whose query operations that may reach the network are counted (reading the cache is not one). */
export function counted(server: ReturnType<typeof createServer>) {
  const operations: number[] = [];
  const client = server.client(true, [
    mapExchange({
      onOperation: (operation) =>
        void (
          operation.kind === 'query' &&
          operation.context.requestPolicy !== 'cache-only' &&
          operations.push(operation.key)
        ),
    }),
  ]);
  return { client, operations };
}
