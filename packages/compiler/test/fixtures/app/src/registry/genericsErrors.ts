import { startQuery, type Todo } from '../graphql';

// A generic interface whose method returns its type argument holds data the compiler
// does not follow to which object's method runs (TACTIQL1001, naming what to change).
interface Getter<Row> {
  get(): Row;
}

function getterDone(getter: Getter<Todo>) {
  return getter.get().done;
}

export function Got() {
  const todo = startQuery().todo({ id: '3' })!;
  return getterDone({ get: () => todo });
}
