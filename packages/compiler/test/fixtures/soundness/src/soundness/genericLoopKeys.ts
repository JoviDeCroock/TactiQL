import { startQuery } from '../graphql';

// A hand-written pick: each key of the list the call gives, copied into a new object by a for...of loop. Selected as
// the same helper written with Object.fromEntries(keys.map(...)) is: by the keys the call writes, a list or rest arguments.

function loopPick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}
export function LoopPick() {
  const todo = startQuery().todo({ id: '1' });
  const picked = todo && loopPick(todo, ['text', 'done']);
  return [picked?.text, picked?.done];
}
function loopPickRest<T extends object, K extends keyof T>(obj: T, ...keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) {
    // (A condition decides which keys are copied: each key it may copy is selected.)
    if (key !== 'id') out[key] = obj[key];
  }
  return out;
}
export function LoopPickRest() {
  const todo = startQuery().todo({ id: '1' });
  return todo && loopPickRest(todo, 'text', 'done').done;
}
const FIELDS = ['text'] as const;
export function LoopPickConst() {
  const todo = startQuery().todo({ id: '1' });
  return todo && loopPick(todo, FIELDS).text;
}
