import { startQuery, type Todo } from '../graphql';

// What a function returns that the compiler does not follow: one error naming the call (see returnedFnAdvice.ts).
function facDeep(n: number): (t: Todo) => string {
  return n > 0 ? facDeep(n - 1) : (t: Todo) => t.text;
}
export function Recursive() {
  return facDeep(2)(startQuery().todos({ limit: 1 })[0]!);
}
const facShared = [(t: Todo) => t.id];
const facOther = (t: Todo) => t.text;
function facSharedList() {
  return facShared;
}
export function ChangedByCaller() {
  const t = startQuery().todos({ limit: 2 })[0]!;
  return facSharedList().map((f) => f(t)).join();
}
export function facAdd() {
  facSharedList().push(facOther);
}
const facCellsOut = { text: (t: Todo) => t.text, done: (t: Todo) => String(t.done) };
declare function facPickFrom<T>(holder: Record<string, T>, key: string): T;
export function LibraryPick(key: 'text' | 'done') {
  return startQuery().todos({ limit: 3 }).map(facPickFrom(facCellsOut, key)).join();
}
