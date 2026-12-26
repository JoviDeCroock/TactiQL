import { startQuery, type Todo } from '../graphql';

// What an iterator hands out, the items of a Set or an iterable class, a call of a parameter typed after a function (any
// caller may pass any): TACTIQL1055, never the first function only. A generator's items are followed (Generated).
class QaShows {
  show(todo: Todo) {
    return todo.text;
  }
}
export function qaPatchShows() {
  QaShows.prototype.show = (todo: Todo) => String(todo.done);
}
const qaReadText = (todo: Todo) => todo.text;
const qaReadDone = (todo: Todo) => String(todo.done);
const qaSetFns = new Set([qaReadText, qaReadDone]);
function* qaYielded() {
  yield qaReadText;
  yield qaReadDone;
}
class QaPair {
  *[Symbol.iterator]() {
    yield qaReadText;
    yield qaReadDone;
  }
}

export function ShowsNext() {
  return [...[new QaShows().show]][Symbol.iterator]().next().value!(startQuery().todos({ limit: 1 })[0]!);
}
export function SetEach() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  qaSetFns.forEach((read) => read(todo));
}
export function Generated() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  for (const read of qaYielded()) read(todo);
}
export function Iterable() {
  const todo = startQuery().todos({ limit: 1, offset: 1 })[0]!;
  for (const read of new QaPair()) read(todo);
}

const qaMakeText = () => (todo: Todo) => todo.text;
const qaMakeDone = () => (todo: Todo) => String(todo.done);
function qaApplyMade(make: typeof qaMakeText, todo: Todo) {
  return make()(todo);
}
export function ParameterTyped(flag: boolean) {
  return qaApplyMade(flag ? qaMakeText : qaMakeDone, startQuery().todos({ limit: 2 })[0]!);
}
