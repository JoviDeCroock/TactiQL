import { startQuery, type Todo, type User } from '../graphql';

// What a call returns, of a callee that may be either of two functions: the reads of each one's result.
type QaPick = (todo: Todo) => User | null | undefined;
const qaAuthorOf: QaPick = (todo) => todo.author;
const qaCommenterOf: QaPick = (todo) => todo.comments({ first: 1 })[0]?.author;
const qaPicks = { author: qaAuthorOf, commenter: qaCommenterOf };
const qaPickMap = new Map([['author', qaAuthorOf], ['commenter', qaCommenterOf]]);
class QaPicker {
  pick(todo: Todo): User | null | undefined {
    return todo.author;
  }
}
export function qaPatchPicker() {
  QaPicker.prototype.pick = qaCommenterOf;
}

export function Aliased(flag: boolean) {
  const pick = flag ? qaAuthorOf : qaCommenterOf;
  return pick(startQuery().todos({ limit: 1 })[0]!)?.name;
}
export function Keyed(flag: boolean) {
  return qaPicks[flag ? 'author' : 'commenter'](startQuery().todos({ limit: 2 })[0]!)?.name;
}
export function EitherObject(flag: boolean) {
  return (flag ? { pick: qaAuthorOf } : { pick: qaCommenterOf }).pick(startQuery().todos({ limit: 3 })[0]!)?.name;
}
export function FromMap(flag: boolean) {
  return qaPickMap.get(flag ? 'author' : 'commenter')!(startQuery().todos({ limit: 1, offset: 1 })[0]!)?.name;
}
export function MethodAlias() {
  const pick = new QaPicker().pick;
  return pick(startQuery().todos({ limit: 2, offset: 1 })[0]!)?.name;
}
