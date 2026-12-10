import { startQuery, type Todo } from '../graphql';

// A function a parameter's default gives (QA pass 8, #4): a call that passes nothing there runs it.
const qaMake = (read: (todo: Todo) => string = (todo) => todo.text) => () => (todo: Todo) => read(todo);
export function Default() {
  return qaMake()()(startQuery().todos({ limit: 1 })[0]!);
}
export function Given() {
  return qaMake((todo) => String(todo.done))()(startQuery().todos({ limit: 2 })[0]!);
}
function qaReadAuthor(todo: Todo) {
  return todo.author?.name ?? 'nobody';
}
function qaMakeNamed(read: (todo: Todo) => string = qaReadAuthor) {
  return (todo: Todo) => read(todo);
}
export function NamedDefault() {
  return qaMakeNamed()(startQuery().todos({ limit: 3 })[0]!);
}
function qaApply(todo: Todo, read: (todo: Todo) => string = (each) => String(each.done)) {
  return read(todo);
}
export function Applied() {
  return qaApply(startQuery().todos({ limit: 4 })[0]!);
}
