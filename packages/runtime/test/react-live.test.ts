/**
 * A React component reading a live query (`api.live()`). `@preact/signals-react` is not
 * installed here, so the component subscribes the way its `useSignals()` does: an
 * `effect` that reads the signals, behind `useSyncExternalStore`.
 */
import { Window } from 'happy-dom';
import { effect, signal, type ReadonlySignal } from '@preact/signals-core';
import { expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { createServer, until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { StrictMode, act, createElement: h, useSyncExternalStore } = await import('react');
const { createRoot } = await import('react-dom/client');
const { connect } = await import('../src/signals.ts');

interface Todo {
  id: string;
  text: string;
}

const todos: CompiledDefinition = {
  artifact: {
    kind: 'query',
    name: 'state_todosQuery',
    id: 'state_todosQuery',
    document: 'query state_todosQuery($limit: Int) { todos_1: todos(limit: $limit) { __typename id text } }',
    typenames: ['Todo'],
  },
  arity: 1,
  variables: (limit) => [{ limit }, limit],
  read: (data) => (data as { todos_1: Todo[] }).todos_1,
};

/** The value of a signal, re-rendering when it changes. */
function useValue<T>(source: ReadonlySignal<T>): T {
  return useSyncExternalStore(
    (changed) => effect(() => {
      void source.value;
      changed();
    }),
    () => source.peek(),
  );
}

it('renders a live query in a React component under StrictMode with one request', async () => {
  const server = createServer();
  const api = connect(server.client());
  const limit = signal(2);
  const list = api.live(todos, limit);
  function List() {
    const data = useValue(list.data) as Todo[] | undefined;
    const loading = useValue(list.loading);
    return h('p', null, data ? data.map((todo) => todo.text).join(' ') : loading ? 'Loading' : 'Nothing');
  }
  const container = document.createElement('div');
  const root = createRoot(container as never);
  await act(() => root.render(h(StrictMode, null, h(List, null))));
  await until(() => expect(container.textContent).toBe('t1 t2'));
  expect(server.requests.length).toBe(1);
  await act(() => void (limit.value = 3));
  await until(() => expect(container.textContent).toBe('t1 t2 t3'));
  expect(server.requests.length).toBe(2);
  await act(() => root.unmount());
});
