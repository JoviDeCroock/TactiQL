import { startQuery } from '../graphql';
import * as R from './hooksBarrel';

// A hook reached through a namespace and a re-export under another name is still the hook.
export function NamespaceState(show: boolean) {
  const q = startQuery();
  const [saved] = R.state(q.todo({ id: '1' }));
  return show && saved?.text;
}

export function NamespaceDeferred(show: boolean) {
  const q = startQuery();
  const todo = R.later(q.todo({ id: '1' }));
  return show && todo?.text;
}

export function BracketDeferred(show: boolean) {
  const q = startQuery();
  const todo = R['later'](q.todo({ id: '1' }));
  return show && todo?.text;
}
