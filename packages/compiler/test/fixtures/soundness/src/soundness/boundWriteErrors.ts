import { startQuery } from '../graphql';
import { increment } from './checkHelpers';

// Bound functions that write what an argument of the query is read from:
// `bind` is followed, so the function runs with what it is
// bound to first. Each is TACTIQL1004 at the read.

type Item = { n: number };

function bumpItem(value: Item) {
  value.n++;
}

export function Bind(p: Item) {
  const q = startQuery();
  const change = bumpItem.bind(null, p);
  change();
  return q.todos({ limit: p.n }).length;
}

export function CrossModuleBind(p: Item) {
  const q = startQuery();
  const change = increment.bind(null, p);
  change();
  return q.todos({ limit: p.n }).length;
}
