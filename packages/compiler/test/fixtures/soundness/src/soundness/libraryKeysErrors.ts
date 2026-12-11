import { sortBy } from 'lodash';
import { track, store } from 'any-chart';
import { startQuery, type Todo } from '../graphql';

// A field named by a string not known until the program runs, and data handed to a library typed to read any field
// (`unknown`, an index signature): each refused, naming what to hand it.
export function SortedByString(key: string) {
  const todos = startQuery().todos({ limit: 2 });
  return sortBy(todos, key).map((todo) => todo.id);
}

export function Tracked() {
  const todo = startQuery().todo({ id: '1' })!;
  track(todo);
  return todo.id;
}

export function Stored(todo: Todo) {
  store('todo', todo);
  return todo.id;
}

export function TrackedInObject() {
  const todo = startQuery().todo({ id: '1' })!;
  track({ todo });
  return todo.id;
}
