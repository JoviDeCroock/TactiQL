import { startQuery } from '../graphql';
import { useDeferredValue, useState } from './hooks';
import * as R from './hooksBarrel';

// A library hook however its callee is written: by name, through a namespace with a dot,
// a literal key or a key the checker knows, a const alias, a destructured binding. Each
// Deferred* fetches what it reads whatever the condition; each State* is rejected.
const LATER = 'later';
const STATE = 'state';
const later = R.later;
const state = R.state;
const laterByKey = R[LATER];
const stateByKey = R[STATE];
const { later: deferred, state: kept } = R;

export function DeferredDirect(show: boolean) {
  const todo = useDeferredValue(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateDirect(show: boolean) {
  const [todo] = useState(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredNamespace(show: boolean) {
  const todo = R.later(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateNamespace(show: boolean) {
  const [todo] = R.state(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredBracket(show: boolean) {
  const todo = R['later'](startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateBracket(show: boolean) {
  const [todo] = R['state'](startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredTemplateKey(show: boolean) {
  const todo = R[`later`](startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateTemplateKey(show: boolean) {
  const [todo] = R[`state`](startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredConstKey(show: boolean) {
  const todo = R[LATER](startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateConstKey(show: boolean) {
  const [todo] = R[STATE](startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredConstAlias(show: boolean) {
  const todo = later(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateConstAlias(show: boolean) {
  const [todo] = state(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredAliasOfKey(show: boolean) {
  const todo = laterByKey(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateAliasOfKey(show: boolean) {
  const [todo] = stateByKey(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function DeferredDestructured(show: boolean) {
  const todo = deferred(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}

export function StateDestructured(show: boolean) {
  const [todo] = kept(startQuery().todo({ id: '1' }));
  return show && todo?.text;
}
