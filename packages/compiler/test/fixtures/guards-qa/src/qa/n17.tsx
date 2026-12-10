import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function Twice() {
  const todo = startQuery().todo;
  const done = todo.done;
  const open = !done;
  return open && <Details todo={todo} />;
}

export function OfProp({ props }: { props: { open: boolean } }) {
  const todo = startQuery().todo;
  const open = props.open || Math.random() > 2;
  return open && <Details todo={todo} />;
}
