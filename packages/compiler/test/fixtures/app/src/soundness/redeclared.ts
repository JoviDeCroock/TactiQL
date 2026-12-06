import { startQuery } from '../graphql';

// `var` may declare a binding again: the second declaration assigns it.
export function Redeclared() {
  const q = startQuery();
  var t = q.todo({ id: '1' });
  var t = q.todo({ id: '2' });
  return t?.text;
}

export function RedeclaredInLoop() {
  const q = startQuery();
  var t = q.todo({ id: '1' });
  for (var t of [q.todo({ id: '3' })]) {}
  return t?.text;
}
