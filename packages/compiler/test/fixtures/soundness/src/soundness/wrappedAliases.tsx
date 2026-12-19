import { type ForwardedRef, forwardRef, memo } from 'react';
import { startQuery, type Todo } from '../graphql';

// Components made by memo() and forwardRef(), renamed by a const (`const fa = A`) and picked by a condition: each one it
// may be is followed, as plain functions are. A branch the compiler cannot see into is TACTIQL1055 at that branch.

const A = memo(({ todo }: { todo: Todo }) => <span>{todo.text}</span>);
const B = forwardRef(({ todo }: { todo: Todo }, ref: ForwardedRef<HTMLSpanElement>) => <span ref={ref}>{String(todo.done)}</span>);
const C = memo(({ todo }: { todo: Todo }) => <span>{todo.tags.join(', ')}</span>);
const fa = A;
const fb = B;
const fc = C;
const none: typeof A | null = null;
function same<F>(read: F): F {
  return read;
}
declare function made(): typeof A;
declare function madeOther(): typeof A;

export function Conditional({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '1' })!;
  const Read = flag ? fa : fb;
  return <Read todo={todo} />;
}

export function Swapped({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '2' })!;
  const Read = !flag ? fb : fa;
  return <Read todo={todo} />;
}

export function ThreeWay({ flag, other }: { flag: boolean; other: boolean }) {
  const todo = startQuery().todo({ id: '3' })!;
  const Read = flag ? fa : other ? fb : fc;
  return <Read todo={todo} />;
}

export function Or({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '4' })!;
  const Read = (flag ? fa : none) || fb;
  return <Read todo={todo} />;
}

export function Nullish({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '5' })!;
  const Read = (flag ? fa : none) ?? fb;
  return <Read todo={todo} />;
}

export function And({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '6' })!;
  const Read = flag && fa;
  return Read ? <Read todo={todo} /> : null;
}

export function Generic({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '7' })!;
  const Read = same(flag ? fa : fb);
  return <Read todo={todo} />;
}

function Show({ Read, todo }: { Read: typeof A | typeof B; todo: Todo }) {
  return <Read todo={todo} />;
}

export function Handed({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '8' })!;
  return <Show Read={flag ? fa : fb} todo={todo} />;
}

export function OneUnseen({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '9' })!;
  const Read = flag ? fa : made();
  return <Read todo={todo} />;
}

export function BothUnseen({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '10' })!;
  const Read = flag ? made() : madeOther();
  return <Read todo={todo} />;
}

export function BothUnseenHanded({ flag }: { flag: boolean }) {
  const todo = startQuery().todo({ id: '11' })!;
  return <Show Read={flag ? made() : madeOther()} todo={todo} />;
}
