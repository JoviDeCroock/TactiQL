import { computed, signal, useComputed, useSignal } from '@preact/signals';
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

// A computed signal is what the signals it reads hold: a write to one of them while
// rendering, before the read, is stale too, through computeds of computeds as well.
const base = signal(1);
const step = signal(2);
const total = computed(() => base.value + step.value);
const doubled = computed(() => total.value * 2);

export function ComputedWrite() {
  const query = startQuery();
  base.value = 6;
  return query.todos({ limit: total.value }).length;
}

export function NestedComputed() {
  const query = startQuery();
  step.value = 3;
  return query.todos({ limit: doubled.peek() }).length;
}

export function LocalComputed() {
  const first = useSignal(1);
  const more = useComputed(() => first.value + 1);
  const query = startQuery();
  first.value = 4;
  return query.todos({ limit: more.value }).length;
}

// Not stale: a write before the query starts, in a handler, or to a signal the computed does not read.
const other = signal(0);
export function ComputedFine() {
  base.value = 2;
  const query = startQuery();
  other.value = 5;
  return <button onClick={() => (step.value += 1)}>{query.todos({ limit: total.value }).length}</button>;
}
