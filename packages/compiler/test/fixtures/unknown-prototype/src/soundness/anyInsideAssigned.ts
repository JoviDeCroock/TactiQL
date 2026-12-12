import { startQuery } from '../graphql';

// anyInsideErrors.ts's case of Object.assign into an object typed any: here, as a write into an object the compiler cannot
// tell makes the calls of methods of the whole project TACTIQL1055.
export function Assigned() {
  const todo = Object.assign({} as any, startQuery().todos({ limit: 2 })[0]);
  return [String(todo.text)];
}
