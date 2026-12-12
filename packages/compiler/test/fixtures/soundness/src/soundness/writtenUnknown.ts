import { startQuery, type Todo } from '../graphql';

// A function written onto the member called that the compiler cannot tell: TACTIQL1055 naming the write (was: silent, only
// the class's method selected). What to write instead: writtenUnknownAdvice.ts.
class Base {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
declare const external: (todo: Todo) => unknown;
declare function make(): (todo: Todo) => unknown;
export function External() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const r = new Base();
  r.render = external;
  return r.render(todo);
}
export function Made() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  const r = new Base();
  r.render = make();
  return r.render(todo);
}
