import { startQuery, type Todo } from './graphql';

declare function isTodo(value: unknown): value is Todo;
declare function assertTodo(value: unknown): asserts value is Todo;

// Receivers declared as one object type that predicates narrow to schema data: the
// compiler must ask the checker for their types at each read, not reuse the declared one.
function Checked({ item }: { item: {} }) {
  return isTodo(item) ? item.text : null;
}

function Asserted({ item }: { item: {} }) {
  assertTodo(item);
  return item.done;
}

export function NarrowedReceivers() {
  const todo = startQuery().todo({ id: '1' });
  return todo && [<Checked item={todo} />, <Asserted item={todo} />];
}
