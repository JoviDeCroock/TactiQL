import { startQuery, type Todo } from './graphql';
import { TodoItem } from './TodoItem';

// A prop typed structurally selects what the type can read.
function Avatar({ user }: { user: { name: string } }) {
  return <b>{user.name}</b>;
}

export function Structural() {
  const q = startQuery();
  const todo = q.todo({ id: '1' });
  return todo?.author && <Avatar user={todo.author} />;
}

// Through lists, nullability and nested objects.
function summary(todos: readonly { text: string; author: { name: string } | null }[]) {
  return todos.map((todo) => `${todo.text} by ${todo.author?.name}`).join(', ');
}

function describe(value: { who: { id: string } | null; count: number }) {
  return `${value.who?.id}: ${value.count}`;
}

export function Nested() {
  const q = startQuery();
  const todo = q.todo({ id: '2' });
  return [summary(q.todos({ limit: 2 })), todo && describe({ who: todo.author, count: 1 })];
}

// Places that read nothing typed select nothing (console.log prints what was fetched; a library typed `unknown`
// would be TACTIQL1352).
function first<T>(items: readonly T[]): T | undefined {
  return items[0];
}

export function Loose() {
  const q = startQuery();
  const todos = q.todos({ limit: 3 });
  console.log(todos);
  return first(todos)?.done;
}

// Schema data read through a structural type, a rest element, a copy or an object literal.
export function Copies() {
  const q = startQuery();
  const todo = q.todo({ id: '4' })!;
  const { id, ...rest } = todo;
  const copy = { ...todo, extra: 1 };
  const view = { todo, n: 1 };
  const { todo: again } = view;
  const narrow: { author: { name: string } | null } = todo;
  return [id, rest.text, copy.done, view.todo.author?.id, again.comments({ first: 1 }).length, narrow.author?.name];
}

// A component passing its own props on spreads its children's fragments on its own.
function Wrapper(props: { todo: Todo; compact?: boolean }) {
  return <TodoItem {...props} />;
}

export function Wrapped() {
  const q = startQuery();
  const todo = q.todo({ id: '5' });
  return todo && <Wrapper todo={todo} compact />;
}
