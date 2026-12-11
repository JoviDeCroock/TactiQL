import { JSON } from 'json-package';
import { startQuery } from '../graphql';

// A package's export named JSON is not the global: its stringify is a library function like any other (QA13 #3).
export function Imported() {
  const todo = startQuery().todo({ id: '1' })!;
  return [todo.id, JSON.stringify(todo)];
}
