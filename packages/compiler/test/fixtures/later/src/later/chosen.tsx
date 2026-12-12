import { Later, startQuery, type Todo } from '../graphql';

function Title({ todo }: { todo: Todo }) {
  return <h2>{todo.text}</h2>;
}

// One branch defers Title, the other renders it at once: never both, so the part is not empty.
export function Chosen({ open }: { open: boolean }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && (open ? <Later pending="waiting"><Title todo={todo} /></Later> : <Title todo={todo} />);
}

// Both under `open`: the part brings nothing the first part does not whenever it is there (TACTIQL1345).
export function SameCondition({ open }: { open: boolean }) {
  const todo = startQuery().todo({ id: '1' });
  return todo && <div>{open && <Title todo={todo} />}{open && <Later pending="waiting"><Title todo={todo} /></Later>}</div>;
}
