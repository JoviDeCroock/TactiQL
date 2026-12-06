import { useSignal } from '@preact/signals';
import { startQuery } from '../graphql';

declare function register(handler: () => void): void;

// A write while rendering, between the start of the query and the read, is stale.
export function DuringRender({ id }: { id: string }) {
  const first = useSignal(1);
  const todo = startQuery().todo({ id });
  first.value = 2;
  return todo?.comments({ first: first.value }).length;
}

// So is one in a function called while rendering.
export function CalledNow() {
  const first = useSignal(1);
  const bump = () => {
    first.value++;
  };
  const query = startQuery();
  bump();
  return query.todos({ limit: first.value }).length;
}

// A named handler that is also handed to code that may call it at any time.
export function HandedOn() {
  const first = useSignal(1);
  const onClick = () => {
    first.value++;
  };
  const query = startQuery();
  register(onClick);
  return <button onClick={onClick}>{query.todos({ limit: first.value }).length}</button>;
}

// Not a signal: an object with a `value` written in a handler before the read.
export function NotSignal({ box }: { box: { value: number } }) {
  const query = startQuery();
  return (
    <div>
      <button onClick={() => box.value++}>more</button>
      {query.todos({ limit: box.value }).length}
    </div>
  );
}
