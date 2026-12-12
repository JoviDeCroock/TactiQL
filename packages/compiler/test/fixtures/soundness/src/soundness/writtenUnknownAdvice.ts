import { startQuery, type Todo } from '../graphql';

// What TACTIQL1055 says to write for writtenUnknown.ts: the method declared in a class, or a function the compiler sees written there.
class Base {
  render(todo: Todo): unknown {
    return todo.text;
  }
}
class Done extends Base {
  override render(todo: Todo) {
    return todo.done;
  }
}
function renderDone(todo: Todo) {
  return todo.done;
}
export function InClass() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const r = new Done();
  return r.render(todo);
}
export function Named() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  const r = new Base();
  r.render = renderDone;
  return r.render(todo);
}
