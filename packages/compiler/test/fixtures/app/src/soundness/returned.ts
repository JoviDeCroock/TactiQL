import { startQuery, type Todo } from '../graphql';

// A function a call returns that the compiler does not follow to a function named in the project,
// called with schema data, and a function whose result is read, that may be one of several functions: what every function it may be reads is
// selected, or the call is an error that says what to change, never what one of them reads.
const author = (todo: Todo) => todo.author?.name;
class Holder {
  constructor(private cell: (todo: Todo) => unknown) {}
  get() {
    return this.cell;
  }
}
const curried = (big: boolean) => (todo: Todo) => (big ? todo.text : todo.done);

const first = () => startQuery().todos({ limit: 1 })[0]!;
const second = () => startQuery().todos({ limit: 2 })[1]!;

export function Method() {
  return new Holder(author).get()(first());
}
export function Curried(big: boolean) {
  return curried(big)(first());
}

// What a call returns.
function chooser(big: boolean) {
  return big ? first : second;
}
const getters = { first, second };
let later = first;
export function setLater() {
  later = second;
}
function typed(get: typeof first) {
  return get().text;
}

export function ReturnedGetter(big: boolean) {
  return chooser(big)().text;
}
export function GetterByKey(key: keyof typeof getters) {
  return getters[key]().text;
}
export function ReassignedGetter() {
  return later().text;
}
export function TypedGetter() {
  return typed(second);
}
export function LocalGetter(big: boolean) {
  let get = first;
  if (big) get = second;
  return get().text;
}
