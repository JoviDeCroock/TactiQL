import type { Todo } from './graphql';
import { loadingTodo } from './queries';

// Conditions on the live query's own loading and error signals select the field unconditionally.
function Tags({ todo }: { todo: Todo }) {
  return loadingTodo.loading.value ? <p>Refreshing</p> : <p>{todo.tags.join(', ')}</p>;
}
function row(todo: Todo) {
  return loadingTodo.error.value ? todo.id : todo.text;
}
export function App() {
  const todo = loadingTodo.data.value;
  return todo ? <section><Tags todo={todo} />{row(todo)}</section> : <p>Loading</p>;
}
