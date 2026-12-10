import { startQuery, type Todo } from '../graphql';

/** The todo again, by its key: its own request when it renders. */
export function Author({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <span>{`${todo.text}: ${more.author?.name ?? 'nobody'}${more.done ? ' done' : ''}`}</span>;
}

/** A request per row. */
export function List() {
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((todo) => <li key={todo.id}><Author todo={todo} /></li>)}</ul>;
}

/** Behind a guard on query data: asked only where it shows. */
export function Shown({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <div>{todo.text}{todo.done && <Author todo={todo} />}</div>;
}
