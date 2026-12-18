import { startQuery, type Todo } from '../graphql';
import { sizeOf } from './moduleSelfRead';

// The object this module exports as its default has no name here: the query imports the module itself to read it.
export default { size: 77 };
export function Run() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => sizeOf(todo.author!));
}
