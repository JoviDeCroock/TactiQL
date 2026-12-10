import { startQuery, type Todo } from '../graphql';

// What the errors of heldItemSwapped.ts say: keep the id, and hand the data to the method that reads it.
class Holder {
  id: string;
  constructor(id: string) {
    this.id = id;
  }
  swap(other: string) {
    this.id = other;
  }
  text(todo: Todo) {
    return todo.text;
  }
}
export function Swapped() {
  const todos = startQuery().todos({ limit: 2 });
  const holder = new Holder(todos[0]!.id);
  holder.swap(todos[1]!.id);
  return holder.text(todos.find((todo) => todo.id === holder.id)!);
}
