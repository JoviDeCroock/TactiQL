import { startQuery } from '../../graphql';
export function ChangedArgument(p: { n: number }) {
  const q = startQuery();
  p.n++; // mistake
  return q.todos({ limit: p.n })[0]?.text;
}
