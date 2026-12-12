import { columnsOf, useGrid, type CellInfo, type Column } from 'row-grid';
import { startQuery, type Todo } from '../graphql';

// Rows handed to a library with callbacks that reach a row through the library's own types: what each reads of the
// row is the data's, selected on the rows (was: nothing selected, nothing said).

const rendered: Column<Todo>[] = [{ render: (info) => info.row.original.text }];

export function Rendered() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: rendered }).rows.length;
}

const destructured: Column<Todo>[] = [{ render: ({ row }) => row.original.done }];

export function Destructured() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: destructured }).rows.length;
}

const compared: Column<Todo>[] = [{ compare: (a, b) => a.original.text.localeCompare(b.original.text) }];

// The same columns for a second table: read for its rows too.
export function RenderedAgain() {
  const todos = startQuery().todos({ limit: 2 });
  return useGrid({ items: todos, columns: rendered }).rows.length;
}

export function Compared() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: compared }).rows.length;
}

export function Inline() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: [{ render: (info) => info.row.parent?.original.author?.name }] }).rows.length;
}

// Columns a helper of the library makes, at module level: the helper is handed no data, so it holds none (was: TACTIQL1001,
// the helper taken for a list that keeps data, and TACTIQL1013 for the column it makes).
const columns = columnsOf<Todo>();
const helped = [columns.column({ render: (info) => info.row.original.text })];

export function Helped() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: helped }).rows.length;
}

// A function of the module named in the column.
function renderDone(info: CellInfo<Todo, unknown>) {
  return info.row.original.done;
}
const named: Column<Todo>[] = [{ render: renderDone }];

export function Named() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: named }).rows.length;
}

// The value of the column's key, and a row of the list: nothing but the key, and what the list's row reads.
const valued: Column<Todo>[] = [{ key: 'text', render: (info) => String(info.getValue()) + info.rows.map((row) => row.original.done).join() }];

export function Valued() {
  const todos = startQuery().todos({ limit: 3 });
  return useGrid({ items: todos, columns: valued }).rows.length;
}
