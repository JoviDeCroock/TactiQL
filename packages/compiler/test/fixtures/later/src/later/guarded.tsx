import { Later, startQuery, type Todo } from '../graphql';

function Done({ todo, open }: { todo: Todo; open: boolean }) {
  return <div>{todo.text}{open && todo.done}</div>;
}

// `done` comes with the part only when `open`: <Later> waits for it then.
export function Guarded({ open }: { open: boolean }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <div>{todo.text}<Later pending="waiting"><Done todo={todo} open={open} /></Later></div>;
}

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

function Comments({ todo, n }: { todo: Todo; n: number }) {
  return <ul>{todo.comments({ first: n }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

function Parts({ todo, open, n }: { todo: Todo; open: boolean; n: number }) {
  return <div>{open && <Title todo={todo} />}<Comments todo={todo} n={n} /></div>;
}

// A component under a guard inside the part, and a field whose key the variables decide: nothing tells.
export function GuardedChild({ open, n }: { open: boolean; n: number }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Later pending="waiting"><Parts todo={todo} open={open} n={n} /></Later>;
}
