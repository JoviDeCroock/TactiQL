import { startQuery, type Todo } from '../graphql';

// A class that keeps an item and changes it through `this` (`this.todo = other`): not followed, the error
// (what is read of a field cannot be followed back to what is assigned to it). What to write: heldItemSwappedAdvice.ts.
class Holder {
  todo: Todo;
  constructor(todo: Todo) {
    this.todo = todo;
  }
  swap(other: Todo) {
    this.todo = other;
  }
  text() {
    return this.todo.text;
  }
}
export function Swapped() {
  const [first, second] = startQuery().todos({ limit: 2 });
  const holder = new Holder(first!);
  holder.swap(second!);
  return holder.text();
}
