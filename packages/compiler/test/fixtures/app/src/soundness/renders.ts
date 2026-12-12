import { startQuery } from '../graphql';
import { useDeferredValue as defer, useMemo as remember, useState as keep } from './hooks';

// A hook imported under another name is still the hook: state given the query's data here is followed.
export function AliasedState(show: boolean) {
  const q = startQuery();
  const [saved] = keep(q.todo({ id: '1' }));
  return show && saved?.text;
}

// A memoized or deferred value may be the one of an earlier render, fetched while
// `show` was false: what is read from it is fetched whatever `show` is.
export function Memoized(show: boolean) {
  const q = startQuery();
  const todo = q.todo({ id: '1' });
  const memo = remember(() => todo, []);
  return show && memo?.text;
}

export function Deferred(show: boolean) {
  const q = startQuery();
  const todo = defer(q.todo({ id: '1' }));
  return show && todo?.text;
}

// Read from the current render, the condition stays.
export function Current(show: boolean) {
  const q = startQuery();
  const todo = q.todo({ id: '1' });
  return show && todo?.text;
}
