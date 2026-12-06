import { startQuery } from './graphql';
import { authorOf, eachDone, firstComments, useData } from './helpers';
import { TodoItem } from './TodoItem';

declare function log(value: unknown): void;

// Reads of what a project function returns land on the caller's own data.
export function AuthorName() {
  const q = startQuery();
  const todo = q.todo({ id: '1' });
  return todo && <b>{authorOf(todo)?.name} {firstComments(todo).map((comment) => comment.body)}</b>;
}

// An object of such things, taken apart.
export function Dashboard() {
  const q = startQuery();
  const data = useData({ todos: q.todos({ limit: 5 }), viewer: q.viewer });
  const { first } = data;
  return <div>{first?.text} {data.viewer?.name}</div>;
}

// Render props and callbacks of generic project functions read from the data passed alongside.
function List<T>(props: { items: readonly T[]; renderItem: (item: T) => JSX.Element }) {
  return <ul>{props.items.map((item) => props.renderItem(item))}</ul>;
}

function Each<T>(props: { of: readonly T[]; children: (item: T) => JSX.Element }) {
  return <ul>{props.of.map((item) => props.children(item))}</ul>;
}

export function Rendered() {
  const q = startQuery();
  const todos = q.todos({ limit: 2 });
  eachDone(todos, (todo) => log(todo.id));
  return (
    <div>
      <List items={todos} renderItem={(todo) => <TodoItem todo={todo} />} />
      <Each of={todos}>{(todo) => <i>{todo.text}</i>}</Each>
    </div>
  );
}
