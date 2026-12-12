import { startQuery, type Todo } from '../graphql';

// Objects of functions this module changes: a call of one of their functions with data is
// an error naming where (TACTIQL1055), never what the function written in the literal reads,
// and the function assigned is no error of its own.
const cells: Record<string, (todo: Todo) => unknown> = { text: (todo: Todo) => todo.text };
cells.done = (todo: Todo) => todo.done;

const replaced = { text: (todo: Todo) => todo.text as unknown };
replaced['text'] = (todo: Todo) => todo.done;

export function Cells(key: string) {
  return cells[key]!(startQuery().todos({ limit: 1 })[0]!);
}
export function Replaced(key: keyof typeof replaced) {
  return replaced[key](startQuery().todos({ limit: 2 })[0]!);
}
