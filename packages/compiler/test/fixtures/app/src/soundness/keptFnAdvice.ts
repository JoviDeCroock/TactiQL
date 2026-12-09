import { startQuery } from '../graphql';
import { useRef, useState } from './hooks';
import { keptDone, keptText } from './keptFnValues';

// What the errors of keptFnErrors.tsx advise: keep a key, and pick the function from an object written out.
const renders = { text: keptText, done: keptDone };
export function KeyInState() {
  const [kind] = useState<keyof typeof renders>('done');
  return renders[kind](startQuery().todos({ limit: 1 })[0]!);
}
export function KeyInRef() {
  const kind = useRef<keyof typeof renders>('done');
  return renders[kind.current](startQuery().todos({ limit: 2 })[0]!);
}
