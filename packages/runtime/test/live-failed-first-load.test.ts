/**
 * A live query registers for optimistic updates before its first data: while that first load is
 * on its way, a mutation that settles holds its overlay over the query's key (the answer may be
 * from before it). A first load that failed is on its way no more: the overlay goes once nothing
 * else holds it, and the live query that failed does not keep it for good.
 */
import { effect } from '@preact/signals-core';
import { cacheExchange, fetchExchange, type Exchange } from '@urql/core';
import { normalizedCache as graphcache } from '../src/graphcache.ts';
import { describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { overlayCount } from '../src/optimistic.ts';
import { connect } from '../src/signals.ts';
import { until } from './scenarios.ts';

const pending: CompiledDefinition = {
  arity: 0,
  artifact: {
    kind: 'query',
    name: 'FailedTodoQuery',
    id: 'failed-todo',
    document: 'query FailedTodoQuery { todo { __typename id done } }',
    typenames: ['Todo'],
  },
  variables: () => [{}, undefined],
  read: (data) => (data as { todo: { done: boolean } }).todo,
};
const toggle: OperationArtifact = {
  kind: 'mutation',
  name: 'FailedToggleMutation',
  id: 'failed-toggle',
  document: 'mutation FailedToggleMutation { toggleTodo { __typename id done } }',
  typenames: ['Todo'],
  entities: { Todo: { keys: ['id'], fields: ['done'] } },
  optimistic: { keys: { Todo: ['id'] } },
};
const caches = [
  ['document cache', () => cacheExchange],
  ['Graphcache', () => graphcache()],
] as const;

describe('a live query whose first load fails', () => {
  it.each(caches)(
    'lets go of the overlay a mutation held over it meanwhile (%s)',
    async (_name, cache: () => Exchange) => {
      let queries = 0;
      let release = () => {};
      const first = new Promise<void>((resolve) => (release = resolve));
      const api = connect({
        url: 'http://localhost/graphql',
        exchanges: [cache(), fetchExchange],
        preferGetMethod: false,
        fetch: async (_url, init) => {
          if (JSON.parse(String(init?.body)).operationName === toggle.name)
            return Response.json({ data: { toggleTodo: { __typename: 'Todo', id: 't1', done: true } } });
          if (++queries === 1) await first;
          return Response.json({ data: null, errors: [{ message: 'Unavailable' }] });
        },
      });
      const live = api.live(pending);
      // Read, as a component would: the live query runs while something reads it.
      const stop = effect(() => void live.data.value);
      try {
        await until(() => expect(queries).toBe(1));
        await api.mutation(toggle, 'toggleTodo', {}, { optimistic: { id: 't1', done: true }, refetch: false });
        // The first load is on its way: its answer may be from before the mutation, the overlay holds over it.
        expect(overlayCount(api.client)).toBe(1);
        release();
        await until(() => expect(live.error.value?.message).toContain('Unavailable'));
        await until(() => expect(overlayCount(api.client)).toBe(0));
      } finally {
        release();
        stop();
        live.dispose();
      }
    },
  );
});
