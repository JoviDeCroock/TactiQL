import { Code, Guide, Source } from '../reading';
import { metadata } from '../guides';

export function head() {
  return metadata('Mutations and lists', 'Toggle a todo, inspect its optimistic result and find out which lists refetch.');
}

export function Component() {
  return <Guide path="mutations" intro="A mutation starts when an event handler calls a field. In the todo app, toggleTodo returns the updated todo, so its ID ties the response to the row on screen.">
    <h2>Toggle a todo</h2>
    <Code file="src/Toggle.tsx">{`import { startMutation, useAction, type Todo } from './graphql';

export function Toggle({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const next = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
  const [toggle, pending, error] = useAction(() =>
    mutation.toggleTodo(
      { id: todo.id },
      { optimistic: { id: todo.id, status: next } },
    ),
  );
  return <span>
    <button disabled={pending} onClick={() => toggle()}>
      {next === 'DONE' ? 'Mark done' : 'Reopen'}
    </button>
    {error && <span role="alert">{error.message}</span>}
  </span>;
}`}</Code>
    <p>The optimistic object supplies the status while the request is in flight. Its shape matches the object returned by the mutation. A failed request rolls the optimistic change back, and <code>useAction</code> supplies the error for the row to display.</p>
    <h2>See which lists refresh</h2>
    <p>In <code>examples/todos</code>, run <code>pnpm exec nogql check src/TodoItem.tsx</code>. Copy the toggle operation’s name into <code>pnpm exec nogql print</code>. Below the operation, the CLI explains which mounted queries the document cache can patch and which it asks for again.</p>
    <h2>Add or remove a row</h2>
    <p>To show a new todo immediately, pass <code>insert</code> alongside the mutation arguments. Its <code>into</code> field identifies the list, including its arguments. Its <code>value</code> needs a temporary ID and every field the row renders. If one is missing, the compiler points to the reader that needs it.</p>
    <p>A delete that returns a Boolean carries no todo in its response. The example passes <code>{'{ remove: todo }'}</code> to tell the cache which row to remove. See both handlers in <Source path="examples/todos/src/TodoList.tsx">TodoList.tsx</Source>.</p>
  </Guide>;
}
