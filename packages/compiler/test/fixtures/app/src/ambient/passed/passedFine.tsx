import { useContext, useState } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';
import { Density, SIZES } from './settings';

// passedErrors.tsx with the advice applied.
function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}

// The final value computed before the query starts.
function Written({ todo }: { todo: Todo }) {
  return todo.author && <Avatar user={todo.author} size={SIZES.avatar} />;
}
export function WrittenBefore() {
  SIZES.avatar = 64;
  return startQuery().todos({ limit: 1 }).map((todo) => <Written key={todo.id} todo={todo} />);
}

// The provider above the component that starts the query.
function Dense({ todo }: { todo: Todo }) {
  const density = useContext(Density);
  return todo.author && <Avatar user={todo.author} size={density === 'compact' ? 16 : 32} />;
}
export function ProvidedAbove() {
  return <Density value="compact"><Starter /></Density>;
}
function Starter() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Dense todo={todo} />;
}

// The state moved where the query starts and passed down as a prop; the constant read in the child.
function Zoomed({ user, zoom }: { user: User; zoom: number }) {
  return <img src={user.avatar({ size: SIZES.avatar }) ?? ''} data-zoom={zoom} />;
}
function Stateful({ todo, size }: { todo: Todo; size: number }) {
  return todo.author && <><Avatar user={todo.author} size={size} /><Zoomed user={todo.author} zoom={2} /></>;
}
export function Local() {
  const [zoom] = useState(1);
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Stateful todo={todo} size={SIZES.avatar * zoom} />;
}
