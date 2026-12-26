/**
 * The test pattern of "Testing" in the guide: a fixture field that returns a promise is a
 * request in flight, so a test holds the answer of a refetch, sees `isRefreshing` true, lets it
 * go, and sees it false, on `mockClient()`.
 */
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { CompiledDefinition } from '../src/client.ts';
import { mockClientOf, type SchemaTable } from '../src/testing.ts';
import type { OperationArtifact } from '../src/index.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const react = await import('react');
const reactDOM = await import('react-dom/client');
const bindings = await import('../src/react.ts');

const table: SchemaTable = {
  roots: { query: 'Query' },
  types: { Query: { todos: '[Todo!]!' }, Todo: { id: 'ID!', text: 'String!' } },
  possibleTypes: {},
};

const artifact: OperationArtifact = {
  kind: 'query',
  name: 'OpenTodosQuery',
  id: 'open-todos',
  document: 'query OpenTodosQuery($limit: Int) { todos(limit: $limit) { __typename id text } }',
  typenames: ['Todo'],
};
/** `defineQuery((query) => query.todos({ limit: 5 }))`. */
const openTodos: CompiledDefinition = {
  artifact,
  arity: 0,
  variables: () => [{ limit: 5 }, undefined],
  read: (data) => (data as { todos: Todo[] }).todos,
};

interface Todo {
  id: string;
  text: string;
}

const clear: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of clear.splice(0)) cleanup();
});

// React only: what is tested is the mock client's request in flight going through the ledger,
// the same under Preact's binding (preact-refreshing.test.ts renders a refresh there).
describe('isRefreshing on mockClient()', () => {
  it('a fixture holding its answer shows the refresh until the test lets it go', async () => {
    const jsx = react.createElement as (...args: any[]) => any;
    const todos = [{ id: 't1', text: 'Write' }];
    let held = false;
    let answer = () => {};
    const client = mockClientOf(table, {
      query: { todos: () => (held ? new Promise<Todo[]>((resolve) => (answer = () => resolve(todos))) : todos) },
    });
    let refresh = (): Promise<void> => Promise.resolve();
    function OpenTodos() {
      const data = bindings.startQuery(openTodos);
      refresh = () => bindings.refetch(data);
      return jsx(
        'p',
        null,
        `${(data as Todo[]).map((todo) => todo.text).join(',')}${bindings.isRefreshing(data) ? ' Updating' : ''}`,
      );
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const tree = jsx(
      bindings.Provider,
      { value: client },
      jsx(react.Suspense, { fallback: 'Loading' }, jsx(OpenTodos, null)),
    );
    const root = reactDOM.createRoot(container as unknown as Element);
    root.render(tree);
    clear.push(() => root.unmount());
    clear.push(() => container.remove());
    await until(() => expect(container.textContent).toBe('Write'));
    held = true;
    todos[0]!.text = 'Written';
    const done = refresh();
    await until(() => expect(container.textContent).toBe('Write Updating'));
    answer();
    await done;
    await until(() => expect(container.textContent).toBe('Written'));
  });
});
