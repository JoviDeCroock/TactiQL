import { getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { startQuery, type Todo } from '../graphql';

function label(todo: Todo) {
  return todo.text;
}

const labelColumns: ColumnDef<Todo>[] = [{ id: 'label', accessorFn: (todo) => label(todo) }];

// A column's function that hands the row on whole: not followed from here, so TACTIQL1001 at the row, with plain rows
// (was: nothing selected, nothing said).
export function RowHandedOn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ data: [...todos], columns: labelColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}
