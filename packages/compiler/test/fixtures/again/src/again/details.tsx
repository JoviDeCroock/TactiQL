import { startQuery, type Todo } from '../graphql';

/** The todo again, by its key: a request of its own, sent when Details mounts. */
export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <p>{todo.text} by {more.author.name}</p>;
}

export function Page({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Details todo={todo} />;
}

/** The options of any query, after the object. */
export function Fresh({ todo }: { todo: Todo }) {
  const more = startQuery(todo, { requestPolicy: 'network-only' });
  return <p>{more.done ? 'done' : 'open'}</p>;
}

export function FreshPage({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Fresh todo={todo} />;
}
