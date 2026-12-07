import type { Todo } from '../graphql';

export interface Column<Row> {
  title: string;
  cell: (row: Row) => string;
}

/** A registry in its own module, read by tables in another. */
export const todoColumns: Column<Todo>[] = [
  { title: 'Text', cell: (todo) => todo.text },
  { title: 'Author', cell: (todo) => todo.author?.name ?? '' },
];
