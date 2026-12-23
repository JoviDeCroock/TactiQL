import { prop } from 'ramda';
import { startQuery } from '../graphql';

// A function a library made whose type says what it reads (ramda's `prop('text')`, typed
// `<U extends { text?: unknown }>(obj: U) => U['text']`), held in a const: read as the call written in place. Was silent.
export function MadeKeyHeld() {
  const text = prop('text');
  return startQuery().todos({ limit: 2 }).map(text).join();
}
