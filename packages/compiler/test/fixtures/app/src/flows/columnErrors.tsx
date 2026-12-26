import { startQuery, type Todo } from '../graphql';

interface Column {
  id: string;
  cell: (row: Todo) => unknown;
}

function DataTable({ rows, columns }: { rows: readonly Todo[]; columns: readonly Column[] }) {
  return rows.map((row) => columns.map((column) => column.cell(row)));
}

declare function moreColumns(): Column[];

// Passed to two tables: followed through both.
export function Twice() {
  const todos = startQuery().todos({});
  const columns: Column[] = [{ id: 'text', cell: (todo) => todo.text }];
  return [<DataTable rows={todos} columns={columns} />, <DataTable rows={todos} columns={columns} />];
}

// Built by code out of sight, or added to later.
export function Built() {
  const todos = startQuery().todos({});
  const columns: Column[] = [{ id: 'text', cell: (todo) => todo.text }];
  columns.push({ id: 'done', cell: (todo) => todo.done });
  return [<DataTable rows={todos} columns={moreColumns()} />, <DataTable rows={todos} columns={columns} />];
}
