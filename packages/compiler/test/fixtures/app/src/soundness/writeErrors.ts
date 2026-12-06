import { startMutation, startQuery, startSubscription } from '../graphql';
import { bump, count } from './counter';

// A property changed after the query starts would be sent with its old value.
export function Incremented(p: { limit: number }) {
  const q = startQuery();
  p.limit++;
  return q.todos({ limit: p.limit })[0]?.text;
}

export function Replaced(p: { opts: { limit: number } }) {
  const q = startQuery();
  p.opts = { limit: 42 };
  return q.todos({ limit: p.opts.limit })[0]?.text;
}

export function LoopAssigned(p: { n: number }) {
  const q = startQuery();
  for (p.n of [2]) bump();
  return q.todos({ limit: p.n })[0]?.text;
}

export function Imported() {
  const q = startQuery();
  bump();
  return q.todos({ limit: count })[0]?.text;
}

export async function AfterMutation(o: { size: number }) {
  const added = await startMutation().addTodo({ text: 'x' });
  o.size++;
  return added.author?.avatar({ size: o.size });
}

export function AfterSubscribe(p: { size: number }) {
  const result = startSubscription().todoAdded({}, (_previous: string | null | undefined, todo) => todo.author?.avatar({ size: p.size }) ?? null);
  p.size++;
  return result;
}
