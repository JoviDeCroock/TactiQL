import { startQuery, type Todo, type User } from '../graphql';
import { SIZES } from '../ambient/passed/settings';

// One of the component's own props and a value every query can compute, in one
// computation of the child: not both.
function Sum({ user, a, b }: { user: User; a: number; b: number }) {
  return <i>{user.avatar({ size: a + b })}</i>;
}
function Mixed({ todo, extra }: { todo: Todo; extra: number }) {
  return todo.author && <Sum user={todo.author} a={extra} b={SIZES.avatar} />;
}
export function Mix() {
  return startQuery().todos({ limit: 2 }).map((todo) => <Mixed key={todo.id} todo={todo} extra={4} />);
}
