import { useGrid, type Column, type Row } from 'row-grid';
import { startQuery, type Todo } from '../graphql';

declare function describe(row: Row<Todo>): string;

// A callback that hands on a row it reaches through the library's types: not followed from here, TACTIQL1001.
const handedOn: Column<Todo>[] = [{ render: (info) => describe(info.row) }];

export function HandedOn() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: handedOn }).rows.length;
}

// The row's item kept whole: TACTIQL1001 where it is kept.
const kept: Column<Todo>[] = [{ render: (info) => { const todo = info.row.original; return todo; } }];

export function Kept() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: kept }).rows.length;
}

// Items a callback gives back to the library are rows again, which the columns read: not followed, TACTIQL1001.
export function Children() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: [], childrenOf: (todo) => todo.author?.todos }).rows.length;
}
