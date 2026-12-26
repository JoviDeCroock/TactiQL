/**
 * A Preact component reading a live query (`api.live()`) through `@preact/signals`:
 * no hook, no Suspense; it renders again when the signals change, optimistic values
 * of a mutation included.
 */
import { Window } from 'happy-dom';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import type { OperationArtifact } from '../src/index.ts';
import { createServer, query, show } from './optimistic.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { h, render } = await import('preact');
const { act } = await import('preact/test-utils');
const { signal } = await import('@preact/signals');
const { connect } = await import('../src/signals.ts');

interface Todo {
  id: string;
  done: boolean;
}

/** `defineQuery((query, limit: number) => query.todos({ limit }))`, read for `done`. */
const todos: CompiledDefinition = {
  artifact: query(
    'state_todosQuery',
    'query state_todosQuery($limit: Int) { todos(limit: $limit) { __typename id done } }',
  ),
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos: Todo[] }).todos,
};

const toggle: OperationArtifact = {
  kind: 'mutation',
  name: 'ToggleMutation',
  id: 'ToggleMutation',
  document: 'mutation ToggleMutation($id: ID!) { toggleTodo(id: $id) { __typename id done } }',
  typenames: ['Todo'],
  optimistic: { keys: { Todo: ['id'] } },
};

it('renders a live query in a Preact component, again on each change, optimistic values included', async () => {
  const server = createServer();
  server.delay = (request) => (request.operation === 'ToggleMutation' ? 40 : 5);
  const client = server.client();
  const api = connect(client);
  const limit = signal(2);
  // Module level in an app: `export const list = api.live(todos, limit)`.
  const list = api.live(todos, limit);
  let renders = 0;
  function List() {
    renders++;
    if (list.error.value) return h('p', null, list.error.value.message);
    const data = list.data.value as Todo[] | undefined;
    if (!data) return h('p', null, list.loading.value ? 'Loading' : 'Nothing');
    return h('p', null, show(data));
  }
  const root = document.createElement('div');
  document.body.appendChild(root as never);
  await act(() => render(h(List, null), root as never));
  expect(root.textContent).toBe('Loading');
  await until(() => expect(root.textContent).toBe('t1:o t2:o'));
  await act(() => void (limit.value = 3));
  await until(() => expect(root.textContent).toBe('t1:o t2:o t3:o'));
  const done = api.mutation(toggle, 'toggleTodo', { id: 't2' }, { optimistic: { id: 't2', done: true } });
  await until(() => expect(root.textContent).toBe('t1:o t2:x t3:o'));
  expect(server.answered).toBe(0);
  await act(() => done as Promise<never>);
  await until(() => expect(server.answered).toBe(1));
  expect(root.textContent).toBe('t1:o t2:x t3:o');
  // Asked for each limit, and once more by the document cache once the mutation answered (its
  // result has a Todo), a microtask or more after that answer: none for the optimistic value.
  const asked = () =>
    server.requests
      .filter((request) => request.operation === 'state_todosQuery')
      .map(({ variables, after }) => ({ ...variables, after }));
  await until(() =>
    expect(asked()).toEqual([
      { limit: 2, after: 0 },
      { limit: 3, after: 0 },
      { limit: 3, after: 1 },
    ]),
  );
  await until(() => expect(root.textContent).toBe('t1:o t2:x t3:o'));
  expect(renders).toBeLessThan(12);
  await act(() => render(null, root as never));
});
