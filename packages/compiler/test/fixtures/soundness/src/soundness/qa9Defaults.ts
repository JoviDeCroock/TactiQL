import { startQuery, type Todo } from '../graphql';

// A parameter's default where the argument may be undefined: the default runs too, not only what is passed.
type QaRead = (todo: Todo) => string;
const qaReadDone: QaRead = (todo) => String(todo.done);
function qaOrText(read: QaRead = (todo) => todo.text) {
  return read;
}
function qaApplyOr(todo: Todo, read: QaRead = (todo) => todo.text) {
  return read(todo);
}

export function MaybeGiven(flag: boolean) {
  return qaOrText(flag ? undefined : qaReadDone)(startQuery().todos({ limit: 1 })[0]!);
}
export function MaybeAliased(flag: boolean) {
  const read = qaOrText(flag ? undefined : qaReadDone);
  return read(startQuery().todos({ limit: 2 })[0]!);
}
export function MaybeApplied(flag: boolean) {
  return qaApplyOr(startQuery().todos({ limit: 3 })[0]!, flag ? undefined : qaReadDone);
}
