import { startQuery, type Todo } from './graphql';
import { TodoItem } from './TodoItem';

declare function save(todo: Todo): void;

export function NoBody() {
  const q = startQuery();
  const todo = q.todo({ id: '1' });
  if (todo) save(todo);
}

export function Dynamic(props: { as: (props: { todo: Todo }) => null }) {
  const q = startQuery();
  const C = props.as;
  const todo = q.todo({ id: '2' })!;
  return <C todo={todo} />;
}

export function Hidden(props: { extra: { todo: Todo } }) {
  const q = startQuery();
  q.todos();
  return <TodoItem {...props.extra} />;
}

function Comments(props: { todo: { comments: readonly { body: string }[] } }) {
  return props.todo.comments.length;
}

type Deep = { author: { todos: readonly Deep[] } | null };
function deep(value: Deep) {
  return value;
}

export function Shapes() {
  const q = startQuery();
  const todo = q.todo({ id: '3' })!;
  const holder: { todo?: Todo } = {};
  holder.todo = todo;
  return [<Comments todo={todo} />, deep(todo)];
}
