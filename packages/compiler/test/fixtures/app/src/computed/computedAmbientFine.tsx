import { startQuery, type Todo, type User } from '../graphql';
import { SIZES } from '../ambient/passed/settings';

// computedAmbientErrors.tsx and ambient/operators (`n + CFG.size`) with the advice applied:
// the value every query computes passed in as a prop too, from the component that starts
// the query as the other prop is.
function Sum({ user, a, b }: { user: User; a: number; b: number }) {
  return <i>{user.avatar({ size: a + b })}</i>;
}
function Mixed({ todo, extra, size }: { todo: Todo; extra: number; size: number }) {
  return todo.author && <Sum user={todo.author} a={extra} b={size} />;
}
export function Mix() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Mixed key={todo.id} todo={todo} extra={4} size={SIZES.avatar} />);
}

function Added({ user, n, size }: { user: User; n: number; size: number }) {
  return <i>{user.avatar({ size: n + size })}</i>;
}
export function Add({ n }: { n: number }) {
  const viewer = startQuery().viewer;
  return viewer && <Added user={viewer} n={n} size={SIZES.avatar} />;
}
