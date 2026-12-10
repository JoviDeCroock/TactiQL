import { Later, startQuery, type Todo } from '../graphql';

function Comments({ todo }: { todo: Todo }) {
  return <ul>{todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

/** A row: one part per row, the same label. */
function Row({ todo }: { todo: Todo }) {
  return (
    <li>
      {todo.text}
      <Later pending={<p>…</p>}>
        <Comments todo={todo} />
      </Later>
    </li>
  );
}

export function TodoList() {
  const todos = startQuery().todos;
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}

/** A list mapped inside <Later>: the list, every item. */
export function Mapped() {
  const todos = startQuery().todos;
  return (
    <Later pending={<p>…</p>}>
      {todos.map((todo) => <Comments key={todo.id} todo={todo} />)}
    </Later>
  );
}

/** Two sites of one component in one function, and a read outside (text comes with the first part). */
export function Two({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return (
    <div>
      <h1>{todo.text}</h1>
      <Later pending={<p>…</p>}><Comments todo={todo} /></Later>
      <Later pending={<p>…</p>}><Comments todo={todo} /></Later>
    </div>
  );
}

/** Under a prop: @include and @defer on the same spread. */
export function Open({ id, open }: { id: string; open: boolean }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <div>{open && <Later pending={<p>…</p>}><Comments todo={todo} /></Later>}</div>;
}
