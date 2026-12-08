import type { Todo } from '../graphql';

// A class another module extends (see overrides.ts), and the call of its method.
export class Cell {
  render(todo: Todo): unknown {
    return todo.text;
  }
}

export function renderCell(cell: Cell, todo: Todo) {
  return cell.render(todo);
}
