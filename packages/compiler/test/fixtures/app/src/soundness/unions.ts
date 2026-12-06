import { startQuery, type Todo, type User } from '../graphql';

type Held = { a: Todo } | { b: Todo };

function get(x: { a: { text: string } } | { b: { text: string } }) {
  return 'a' in x ? x.a.text : x.b.text;
}

// Each member of the union the value is passed as selects what it can read.
export function PropertyUnion(b: boolean) {
  const t = startQuery().todo({ id: '1' })!;
  const x: Held = b ? { a: t } : { b: t };
  return get(x);
}

type In = { kind: 'a'; v: Todo } | { kind: 'b'; v: User };
type Out = { kind: 'a'; v: { text: string } } | { kind: 'b'; v: { name: string } };

export function Discriminated(flag: boolean) {
  const q = startQuery();
  const x: In = flag ? { kind: 'a', v: q.todo({ id: '1' })! } : { kind: 'b', v: q.viewer! };
  const y: Out = x;
  return y;
}
