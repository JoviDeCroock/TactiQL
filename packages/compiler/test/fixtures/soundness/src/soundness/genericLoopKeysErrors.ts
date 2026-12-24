import { startQuery } from '../graphql';

// Generic picks whose keys are not the ones the call writes: TACTIQL1013, saying why.

// The list gets a key the call passes elsewhere (`done`), after the call wrote ['text'].
function loopPickPlus<T extends object, K extends keyof T>(obj: T, keys: K[], extra: K): Pick<T, K> {
  keys.push(extra);
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}
export function LoopPickPlus() {
  const todo = startQuery().todo({ id: '1' });
  return todo && loopPickPlus(todo, ['text'], 'done').done;
}
// The same, written with map: the list may hold other keys by then.
function mapPickPlus<T extends object, K extends keyof T>(obj: T, keys: K[], extra: K): Pick<T, K> {
  keys.push(extra);
  return Object.fromEntries(keys.map((k) => [k, obj[k]])) as Pick<T, K>;
}
export function MapPickPlus() {
  const todo = startQuery().todo({ id: '1' });
  return todo && mapPickPlus(todo, ['text'], 'done').done;
}
// The list handed to a function that may change it.
function addDone(keys: string[]) {
  keys.push('done');
}
function loopPickHanded<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  addDone(keys as string[]);
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}
export function LoopPickHanded() {
  const todo = startQuery().todo({ id: '1' });
  return todo && (loopPickHanded(todo, ['text']) as { done?: boolean }).done;
}
// The loop's key assigned another one.
function loopPickSwapped<T extends object, K extends keyof T>(obj: T, keys: readonly K[], other: K): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (let k of keys) {
    if (k === keys[0]) k = other;
    out[k] = obj[k];
  }
  return out;
}
export function LoopPickSwapped() {
  const todo = startQuery().todo({ id: '1' });
  return todo && loopPickSwapped(todo, ['text'], 'done' as 'text').text;
}
// Every key of the object: no list the call gives.
function loopPickAll<T extends object, K extends keyof T>(obj: T): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of Object.keys(obj) as K[]) out[k] = obj[k];
  return out;
}
export function LoopPickAll() {
  const todo = startQuery().todo({ id: '1' });
  return todo && (loopPickAll(todo) as { text?: string }).text;
}
