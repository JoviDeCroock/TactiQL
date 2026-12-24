import { startQuery, type Todo } from '../graphql';

// The seed of a reduce a function returns, written as an empty list of the data's type (Saleor's dashboard writes
// Array<T>()): what the reduce puts in is what the function returns, as for `[] as Todo[]`.
function seedsCalled(todos: readonly Todo[]) {
  return todos.reduce((kept, todo) => {
    kept.push(todo);
    return kept;
  }, Array<Todo>());
}
function seedsMade(todos: readonly Todo[]) {
  return todos.reduceRight((kept, todo) => kept.concat([todo]), new Array<Todo>());
}
export function SeedsCalled() {
  return seedsCalled(startQuery().todos({ limit: 2 })).map((todo) => todo.text);
}
export function SeedsMade() {
  return seedsMade(startQuery().todos({ limit: 2 })).map((todo) => todo.author?.name);
}
