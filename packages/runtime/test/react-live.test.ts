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
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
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
    (changed) =>
      effect(() => {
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

it("runs again when a signal only a variable reads changes, the data on screen meanwhile, stale (a reader's condition)", async () => {
  const { isStale } = await import('../src/signals.ts');
  const server = createServer();
  const details = signal(false);
  // A reader's `details.value && todo.text`: `text @include(if: $details)`, computed where the live query runs.
  const guarded: CompiledDefinition = {
    ...todos,
    artifact: {
      ...todos.artifact,
      name: 'state_guardedQuery',
      id: 'state_guardedQuery',
      document:
        'query state_guardedQuery($limit: Int, $details: Boolean!) { todos_1: todos(limit: $limit) { __typename id text @include(if: $details) } }',
      guards: ['details'],
    },
    variables: (limit) => [{ limit, details: details.value }, limit],
  };
  const list = connect(server.client()).live(guarded, 2);
  const shown: string[] = [];
  function List() {
    const data = useValue(list.data) as Todo[] | undefined;
    const loading = useValue(list.loading);
    const text = data ? data.map((todo) => (details.peek() ? (todo.text ?? '?') : todo.id)).join(' ') : 'Loading';
    shown.push(`${text}${loading ? ' (loading)' : ''}${isStale(list) ? ' (stale)' : ''}`);
    return h('p', null, text);
  }
  const container = document.createElement('div');
  const root = createRoot(container as never);
  await act(() => root.render(h(StrictMode, null, h(List, null))));
  await until(() => expect(container.textContent).toBe('t1 t2'));
  await act(() => void (details.value = true));
  await until(() => expect(container.textContent).toBe('t1 t2'));
  await until(() => expect(shown.at(-1)).toBe('t1 t2'));
  // While the new answer loads, the old data stays: the field it lacks reads undefined.
  expect(shown).toContain('? ? (loading) (stale)');
  expect(server.requests.map((request) => request.variables)).toEqual([
    { limit: 2, details: false },
    { limit: 2, details: true },
  ]);
  await act(() => root.unmount());
});
