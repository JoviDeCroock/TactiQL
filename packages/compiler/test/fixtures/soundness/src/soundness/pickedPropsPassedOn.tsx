import { memo, type FC, type ReactNode } from 'react';
import { startQuery, type Todo } from '../graphql';

// A prop typed with some of a schema type's fields, an object field among them, handed on by the component that gets it
// (pickedProps.tsx has the component that reads it itself). What the next one reads of the object field is the first one's
// fragment there, wherever the next one is: a const naming a wrapped component, a helper typed by the same fields and more,
// a component called as a function, props spread on. Found by the oracle's generated programs: each was TACTIQL1001 and
// TACTIQL1007 before the prop's object field got a fragment, then compiled with `author { __typename }` and nothing said.
type Picked = Pick<Todo, 'text' | 'author'>;
type Props = { todo: Picked };

// To a const that names a wrapped component.
const ShowWrapped = memo(({ todo }: Props) => <span>{todo.text}{todo.author?.name}</span>);
const Show = ShowWrapped;
function PassAliased({ todo }: Props) {
  return <Show todo={todo} />;
}
export function Aliased() {
  const todo = startQuery().todos({ limit: 21 })[0]!;
  return <PassAliased todo={todo} />;
}

// To a helper typed by the fields and more (an intersection).
type Extra = Pick<Todo, 'text' | 'author'> & { extra?: number };
function label(row: Extra) {
  return [row.text, row.author?.name].join('');
}
function PassLabelled({ todo }: { todo: Extra }) {
  return <span>{label(todo)}</span>;
}
export function Labelled() {
  const todo = startQuery().todos({ limit: 22 })[0]!;
  return <PassLabelled todo={todo} />;
}

// To a component called as a function, its type an interface with a call signature, typed by an Omit and more.
type Omitted = Omit<Todo, 'note' | 'comments' | 'tags'> & { extra?: number };
interface Shows {
  (props: { todo: Omitted }): ReactNode | Promise<ReactNode>;
}
const ShowCalled: Shows = ({ todo }) => <span>{todo.text}{todo.author?.name}</span>;
const PassCalled: FC<{ todo: Omitted }> = ({ todo }) => ShowCalled({ todo });
export function Called() {
  const todo = startQuery().todos({ limit: 23 })[0]!;
  return <PassCalled todo={todo} />;
}

// Props spread on, to a const that names a wrapped component and to a function.
function PassSpreadAliased(props: Props) {
  return <Show {...props} />;
}
export function SpreadAliased() {
  const todo = startQuery().todos({ limit: 24 })[0]!;
  return <PassSpreadAliased todo={todo} />;
}
function ShowSpread({ todo }: Props) {
  return <span>{todo.text}{todo.author?.name}</span>;
}
function PassSpread(props: Props) {
  return <ShowSpread {...props} />;
}
export function Spread() {
  const todo = startQuery().todos({ limit: 25 })[0]!;
  return <PassSpread todo={todo} />;
}

// The whole schema type, its props spread on to a const that names a wrapped component: what that reads was not selected
// at all (only `id`, nothing said), as on main before the fields' fragment.
type Whole = { todo: Todo };
const ShowWholeWrapped = memo(({ todo }: Whole) => <span>{todo.text}{todo.author?.name}</span>);
const ShowWhole = ShowWholeWrapped;
function PassWhole(props: Whole) {
  return <ShowWhole {...props} />;
}
export function WholeSpreadAliased() {
  const todo = startQuery().todos({ limit: 26 })[0]!;
  return <PassWhole todo={todo} />;
}
