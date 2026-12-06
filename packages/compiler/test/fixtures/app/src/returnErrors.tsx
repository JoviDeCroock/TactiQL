import { startQuery, type Todo } from './graphql';
import { TodoItem } from './TodoItem';

declare function log(value: unknown): void;

// A callee that may call the callback with any todo.
function forEachTodo(todos: readonly Todo[], visit: (todo: Todo) => void): void {
  todos.forEach(visit);
}

function Rows(props: { todos: readonly Todo[]; render: (todo: Todo) => JSX.Element }) {
  return <ul>{props.todos.map((todo) => props.render(todo))}</ul>;
}

function Lone<T>(props: { render: (item: T) => JSX.Element }) {
  return <div />;
}

export function NotGeneric() {
  const q = startQuery();
  const todos = q.todos({});
  forEachTodo(todos, (todo) => log(todo.text));
  return (
    <div>
      <Rows todos={todos} render={(todo) => <TodoItem todo={todo} />} />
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

export function OutOfSight(props: { pick: (todos: readonly Todo[]) => Todo | undefined; first: number }) {
  const q = startQuery();
  const todos = q.todos({});
  const picked = props.pick(todos);
  return <b>{picked?.text} {todos[0] && limited(todos[0], props.first)[0]?.body}</b>;
}
