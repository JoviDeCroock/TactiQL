import { startQuery, type Todo } from '../graphql';
import { todo } from './queries';

function Author({ todo }: { todo: Todo }) {
  return <i>{todo.author?.name}</i>;
}

export function TodoPage({ id }: { id: string }) {
  const data = startQuery(todo, id);
  if (!data) return null;
  return <h1>{data.text}<Author todo={data} /></h1>;
}
