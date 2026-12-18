// A function a getter returns, one reassigned after an await, and .bind() or .apply() of a value of several are followed;
// an index into a tuple of functions is TACTIQL1055, named (QA12, which passed: kept as a test).
import { startQuery, type Todo } from '../graphql';

const textOf = (todo: Todo) => todo.text;
const doneOf = (todo: Todo) => todo.done;

export function Getter(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const readers = { get read() { return second ? doneOf : textOf; } };
  return readers.read(todo);
}

export function Bind(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const read = second ? doneOf : textOf;
  return read.bind(undefined)(todo);
}

export function Apply(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const read = second ? doneOf : textOf;
  // @ts-expect-error: apply() on a union of functions, on purpose
  return read.apply(undefined, [todo]);
}

export function AfterAwait(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return (async () => {
    let read = textOf as (todo: Todo) => string | boolean;
    await Promise.resolve();
    if (second) read = doneOf;
    return read(todo);
  })();
}

export function Tuple(second: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const first = [textOf] as const;
  const readers = [...first, doneOf] as const satisfies readonly ((todo: Todo) => unknown)[];
  const index = second ? 1 : 0;
  return readers[index]?.(todo);
}
