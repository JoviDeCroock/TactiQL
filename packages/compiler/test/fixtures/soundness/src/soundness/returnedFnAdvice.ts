import { startQuery, type Todo } from '../graphql';

// What the errors of returnedFnErrors.ts say to write: each function called by its name, the list written out where it is
// declared, a function written where the data is that picks from an object written out.
const facDeepText = (t: Todo) => t.text;
export function Recursive() {
  return facDeepText(startQuery().todos({ limit: 1 })[0]!);
}
const facWhole = [(t: Todo) => t.id, (t: Todo) => t.text];
function facWholeList() {
  return facWhole;
}
export function ChangedByCaller() {
  const t = startQuery().todos({ limit: 2 })[0]!;
  return facWholeList().map((f) => f(t)).join();
}
const facCellsIn = { text: (t: Todo) => t.text, done: (t: Todo) => String(t.done) };
export function LibraryPick(key: 'text' | 'done') {
  return startQuery().todos({ limit: 3 }).map((item) => facCellsIn[key](item)).join();
}
