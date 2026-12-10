import { startQuery, type Todo } from '../graphql';

// prototypeMethod.ts as its message advises: the method declared in the class.
class Box {
  label(todo: Todo) {
    return todo.text;
  }
  extra(todo: Todo) {
    return todo.done;
  }
}
export function Extra() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return [new Box().label(todo), new Box().extra(todo)];
}
