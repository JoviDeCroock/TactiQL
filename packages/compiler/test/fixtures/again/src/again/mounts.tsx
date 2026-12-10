import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo);
  return <p>{more.author.name}</p>;
}

/** Twice with the same object: one request per row. */
export function SameItemTwice() {
  const todos = startQuery().todos;
  return <div>{todos.map((todo) => <section key={todo.id}><Details todo={todo} /><Details todo={todo} /></section>)}</div>;
}

/** Two objects in a row: two requests per row. */
export function DifferentObjectsInSameRow() {
  const todos = startQuery().todos;
  return <div>{todos.map((todo) => <section key={todo.id}><Details todo={todo} /><Details todo={todo.parent} /></section>)}</div>;
}
