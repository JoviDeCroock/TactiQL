import { startQuery, type Todo } from '../graphql';
import { FacFactory, facBy, facByKey, facColumns, facIdentity, facListOf, facMakeDone, facMakeText, facNested, facPick } from './returnedFnMakers';

// Functions a function returns, called with schema data: each is named after the function returning it, and what it
// reads is spread where a call is followed to it: called at once or kept, of this module or another, an arrow's
// expression body, a method, closing over a key its callers give, in an object or a list returned, through a function
// returning its argument, several returned, nested; and a function handed to a library function that is picked by a key,
// a condition or a default, or that a call returns.
function facLocal() {
  return (todo: Todo) => todo.text;
}
const facArrow = () => (todo: Todo) => String(todo.done);
function facByLocal(key: 'text' | 'done') {
  return (todo: Todo) => String(todo[key]);
}
function facPass<T>(x: T): T {
  return x;
}
const facCells = { text: (t: Todo) => t.text, done: (t: Todo) => String(t.done) };
const facByText = (a: Todo, b: Todo) => a.text.localeCompare(b.text);
const facById = (a: Todo, b: Todo) => b.id.localeCompare(a.id);

export function AtOnce() {
  return facLocal()(startQuery().todos({ limit: 1 })[0]!);
}
export function Kept() {
  const f = facLocal();
  return f(startQuery().todos({ limit: 2 })[0]!);
}
export function ExpressionBody() {
  return facArrow()(startQuery().todos({ limit: 3 })[0]!);
}
export function OtherModule() {
  return facMakeText()(startQuery().todos({ limit: 4 })[0]!);
}
export function OtherKept() {
  const made = facMakeDone();
  return made(startQuery().todos({ limit: 5 })[0]!);
}
export function Method() {
  return new FacFactory().render()(startQuery().todos({ limit: 6 })[0]!);
}
export function ClosedKey() {
  const get = facByLocal('done');
  return get(startQuery().todos({ limit: 7 })[0]!);
}
export function ClosedKeyOther() {
  return facBy('id')(startQuery().todos({ limit: 8 })[0]!);
}
export function ObjectOf() {
  const columns = facColumns();
  return columns.title(startQuery().todos({ limit: 9 })[0]!);
}
export function ObjectOfAtOnce() {
  return facColumns().done(startQuery().todos({ limit: 10 })[0]!);
}
export function ListOf() {
  const t = startQuery().todos({ limit: 11 })[0]!;
  return facListOf().map((cell) => cell(t)).join();
}
export function Identity() {
  const passed = facIdentity((todo: Todo) => todo.text);
  return passed(startQuery().todos({ limit: 12 })[0]!);
}
export function IdentityLocal() {
  const given = facPass((todo: Todo) => String(todo.done));
  return given(startQuery().todos({ limit: 13 })[0]!);
}
export function Several(done: boolean) {
  return facPick(done)(startQuery().todos({ limit: 14 })[0]!);
}
export function Nested() {
  return facNested('<')('>')(startQuery().todos({ limit: 15 })[0]!);
}
export function Sorted() {
  return [...startQuery().todos({ limit: 16 })].sort(facByKey('text')).map((t) => t.id).join();
}
export function MadeInList() {
  const t = startQuery().todos({ limit: 17 })[0]!;
  return [facMakeText(), facMakeDone()].map((f) => f(t)).join();
}
export function PickedByKey(key: 'text' | 'done') {
  return startQuery().todos({ limit: 18 }).map(facCells[key]).join();
}
export function PickedByCondition(flag: boolean) {
  return [...startQuery().todos({ limit: 19 })].sort(flag ? facByText : facById).map((t) => t.author?.name).join();
}
export function PickedByDefault(given?: (t: Todo) => string) {
  return startQuery().todos({ limit: 20 }).map(given ?? facCells.text).join();
}
