import { refetch, startQuery } from '../graphql';
import { todo } from './queries';

export function useTodo(id: string) {
  return startQuery(todo, id, { requestPolicy: 'cache-and-network' });
}

export function TodoTitle({ id }: { id: string }) {
  const data = useTodo(id);
  return <button onClick={() => data && refetch(data)}>{data?.tags.join(', ')}</button>;
}
