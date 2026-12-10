import { startQuery, type Todo } from '../graphql';

// A method added to a class's prototype after the class is declared.
class Box {
  label(todo: Todo) {
    return todo.text;
  }
}
interface Box {
  extra(todo: Todo): unknown;
}
Box.prototype.extra = function (todo: Todo) {
  return todo.done;
};
export function Extra() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [new Box().label(todo), new Box().extra(todo)];
}
