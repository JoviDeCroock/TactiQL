import { startQuery, type Todo, type User } from '../graphql';
import { SIZES } from '../ambient/passed/settings';

// A child computes a field argument from a prop, and a component that receives data
// passes a value every query can compute for it: computed where the query starts.
function Doubled({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}
function Row({ todo }: { todo: Todo }) {
  return todo.author && <Doubled user={todo.author} n={SIZES.avatar} />;
}
export function Ambient() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} />);
}

// With a default where a prop is left out, and with two such values.
function Sum({ user, a, b = 1 }: { user: User; a: number; b?: number }) {
  return <i>{user.avatar({ size: a + b })}</i>;
}
function Plus({ todo }: { todo: Todo }) {
  return todo.author && <Sum user={todo.author} a={SIZES.avatar} />;
}
function Both({ todo }: { todo: Todo }) {
  return todo.author && <Sum user={todo.author} a={SIZES.avatar} b={SIZES.page} />;
}
export function Defaulted() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Plus key={todo.id} todo={todo} />);
}
export function Two() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Both key={todo.id} todo={todo} />);
}

// Through a component between, which passes on what it was given.
function Middle({ user, n }: { user: User; n: number }) {
  return <Doubled user={user} n={n} />;
}
function Outer({ todo }: { todo: Todo }) {
  return todo.author && <Middle user={todo.author} n={SIZES.avatar} />;
}
export function Through() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Outer todo={todo} />;
}
