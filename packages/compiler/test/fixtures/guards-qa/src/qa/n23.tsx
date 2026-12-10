import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function Exit({ open }: { open: boolean }) {
  const todo = startQuery().todo;
  if (!open || todo.done) return null;
  return <Details todo={todo} />;
}

export function Three({ open, ready }: { open: boolean; ready: boolean }) {
  const todo = startQuery().todo;
  return open && todo.done && ready && <Details todo={todo} />;
}

function Row({ todo, open }: { todo: Todo; open: boolean }) {
  return <li>{open && todo.done && <Details todo={todo} />}</li>;
}

export function InFragment({ open }: { open: boolean }) {
  const todo = startQuery().todo;
  return <Row todo={todo} open={open} />;
}
