import { startQuery } from '../graphql';

export function App({ k }: { k: 'author' }) {
  const q = startQuery();
  const todo = q.todo;
  return todo[k].name;
}
