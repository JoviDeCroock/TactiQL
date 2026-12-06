import { startQuery, type Todo } from './graphql';
import { TodoItem } from './TodoItem';

declare function log(value: unknown): void;

// A callee whose code is out of sight may call the callback with any todo.
declare function forEachTodo(todos: readonly Todo[], visit: (todo: Todo) => void): void;

// Generic in the callback's data, but nothing passed alongside it carries any.
function Lone<T>(props: { render: (item: T) => JSX.Element }) {
  return <div />;
}

export function NotGeneric() {
  const q = startQuery();
  const todos = q.todos({});
  forEachTodo(todos, (todo) => log(todo.text));
  return (
    <div>
      <Lone render={(todo: Todo) => <i>{todo.done}</i>} />
    </div>
  );
}

// A higher-order component: nothing alongside TodoItem carries its data.
function withBorder<P>(Component: (props: P) => JSX.Element | null) {
  return (props: P) => <div>{Component(props)}</div>;
}
export const Bordered = withBorder(TodoItem);

// Functions that may return data from anywhere.
function limited(todo: Todo, first: number) {
  return todo.comments({ first });
}

export function OutOfSight(props: { make: () => Todo; first: number }) {
  const q = startQuery();
  const todos = q.todos({});
  const made = props.make();
  return <b>{made.text} {todos[0] && limited(todos[0], props.first)[0]?.body}</b>;
}
