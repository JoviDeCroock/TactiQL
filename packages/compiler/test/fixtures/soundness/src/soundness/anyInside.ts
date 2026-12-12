import { startQuery, type Todo } from '../graphql';

// What anyInsideErrors.ts's fixes give: the cast or annotation left out, or the data's type written where it said any.
export function Plain() {
  const todos = startQuery().todos({ limit: 2 });
  return todos.map((todo) => todo.text);
}
export function Annotated() {
  const todos: readonly Todo[] = startQuery().todos({ limit: 2 });
  return todos.map((todo) => todo.text);
}
export function Destructured() {
  const [first, second] = startQuery().todos({ limit: 2 });
  return [first?.text, second?.text];
}
export function Parameter() {
  const texts = (todos: readonly Todo[]) => todos.map((todo) => todo.text);
  return texts(startQuery().todos({ limit: 2 }));
}
export function Satisfied() {
  const todos = startQuery().todos({ limit: 2 }) satisfies readonly any[];
  return todos.map((todo) => todo.text);
}
export function MutableList() {
  const todos: Todo[] = [...startQuery().todos({ limit: 2 })];
  return Array.isArray(todos) ? todos.map((todo) => todo.text) : [];
}
// A method taking any is no place of the data: what the object holds stays typed.
interface Shelf {
  items: readonly Todo[];
  pick(item: any): void;
}
const identity = <T,>(value: T): T => value;
export function ShelfMethod() {
  const shelf = identity<Shelf>({ items: startQuery().todos({ limit: 2 }), pick() {} });
  return shelf.items.map((todo) => todo.text);
}
