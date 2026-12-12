import { createContext, useContext, useState, type ReactNode } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';
import { Density, SIZES } from './settings';

function Avatar({ user, size }: { user: User; size: number }) {
  return <img src={user.avatar({ size }) ?? ''} />;
}

// A write before the value is passed on (TACTIQL1004 at the write).
function Written({ todo }: { todo: Todo }) {
  SIZES.avatar = 64;
  return todo.author && <Avatar user={todo.author} size={SIZES.avatar} />;
}
export function WrittenBefore() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Written key={todo.id} todo={todo} />);
}

// A write in a component between the start and the one passing it on (TACTIQL1004).
function Unchanged({ todo }: { todo: Todo }) {
  return todo.author && <Avatar user={todo.author} size={SIZES.avatar} />;
}
function Between({ todo }: { todo: Todo }) {
  SIZES.avatar = 48;
  return <Unchanged todo={todo} />;
}
export function WrittenBetween() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Between todo={todo} />;
}

// A provider between the start and the one passing on a context (TACTIQL1137).
function Dense({ todo }: { todo: Todo }) {
  const density = useContext(Density);
  return todo.author && <Avatar user={todo.author} size={density === 'compact' ? 16 : 32} />;
}
export function ProvidedBetween() {
  const todo = startQuery().todo({ id: 't1' });
  return <Density value="compact">{todo && <Dense todo={todo} />}</Density>;
}

// Not a value every query can compute: state of the component, in an expression (TACTIQL1012 names the part).
function Stateful({ todo }: { todo: Todo }) {
  const [zoom] = useState(1);
  return todo.author && <Avatar user={todo.author} size={SIZES.avatar * zoom} />;
}
export function Local() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Stateful todo={todo} />;
}
