import { startQuery } from '../graphql';

export function TodoTexts({ args }: { args: { limit: number; title: string } }) {
  const query = startQuery();
  const todos = query.todos(args);
  return todos.map((todo) => todo.text);
}

export function FirstTodo({ args }: { args: { limit: number; title: string } }) {
  const query = startQuery();
  const [first] = query.todos(args);
  return first?.author?.name;
}

export function Uncalled() {
  const query = startQuery();
  const user = query.viewer;
  return user?.avatar.length;
}
