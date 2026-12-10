import { Later, startQuery, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}
function Count({ count }: { count: number }) {
  return <p>{count}</p>;
}
declare function track(id: string): void;

/** A read as a child of <Later>, and one in a prop of a child: both run in Reads' render. */
export function Reads({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return (
    <Later pending={<p>…</p>}>
      {todo.comments({ first: 20 }).length}
      <Count count={todo.author.name.length} />
      <Comments key={todo.id} todo={todo} />
      <button onClick={() => track(todo.text)}>Track</button>
    </Later>
  );
}

/** Nothing inside reads data: defers nothing. */
export function Nothing({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <div><Comments todo={todo} /><Later pending={<p>…</p>}><p>More</p></Later></div>;
}

/** The way to what a site is given is no read of the part. */
export function Author({ id }: { id: string }) {
  const todos = startQuery().todos;
  return (
    <Later pending={<p>…</p>}>
      {todos.filter((todo) => todo.done).map((todo) => <Comments key={todo.id} todo={todo} />)}
    </Later>
  );
}
