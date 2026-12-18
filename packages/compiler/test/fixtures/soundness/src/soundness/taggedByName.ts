import { startQuery, type Todo } from '../graphql';
import { lastTodo } from './taggedByNameParts';

// Tags named where they are used that start their own query: what is read of what they return is added to that query,
// as for a call by name (`firstTodo(strings)`).
function firstTodo(strings: TemplateStringsArray): Todo {
  return startQuery().todos({ limit: 1 })[0]!;
}
const firstDone = (strings: TemplateStringsArray) => startQuery().todos({ limit: 1 })[0]!;
export function ByName() {
  return firstTodo`1`.text;
}
export function ByConst() {
  return firstDone`1`.done;
}
export function Imported() {
  return lastTodo`1`.text;
}
