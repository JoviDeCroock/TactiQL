import { startQuery, type Todo } from './graphql';

// A key with a dot in it is not a property path.
function Dotted({ todo, 'a.b': x, a }: { todo: Todo; 'a.b'?: boolean; a?: { b?: boolean } }) {
  return [x && todo.text, a?.b && todo.done];
}

export function DottedKeys() {
  const todo = startQuery().todo({ id: '1' });
  return todo && Dotted({ todo, 'a.b': true, a: { b: false } });
}

// Reads its guards in one order; the test reverses it.
function Ordered({ todo, a, b }: { todo: Todo; a?: boolean; b?: boolean }) {
  return [a && todo.text, b && todo.done];
}

export function ReadOrder() {
  const todo = startQuery().todo({ id: '1' });
  return todo && <Ordered todo={todo} a b />;
}
