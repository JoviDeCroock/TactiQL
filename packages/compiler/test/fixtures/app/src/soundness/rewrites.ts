import { startQuery } from '../graphql';

// The key of a field call is found by its token, whatever the key or comments contain.
export function BracketInKey() {
  const q = startQuery();
  return q[['todo' as const][0]!]({ id: '1' })?.text;
}

export function BracketInComment() {
  const q = startQuery();
  return q[/* [ */ 'todo']({ id: '1' })?.text;
}

// A key with effects still runs once in the compiled code.
export function KeyWithEffects(p: { n: number }) {
  const q = startQuery();
  const text = q[(p.n++, 'todo' as const)]({ id: '1' })?.text;
  return [text, p.n];
}
