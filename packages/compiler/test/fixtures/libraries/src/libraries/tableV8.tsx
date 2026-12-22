import { createColumnHelper, getCoreRowModel, useReactTable, flexRender, type ColumnDef } from 'tanstack-table-v8';
import { startQuery, type Todo } from '../graphql';


const doneColumns: ColumnDef<Todo>[] = [{ id: 'done', accessorFn: (todo) => todo.done }];

export function FnColumn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ getCoreRowModel: getCoreRowModel(), data: [...todos], columns: doneColumns });
  return table.getRowModel().rows.length;
}

export function KeyColumn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ getCoreRowModel: getCoreRowModel(), data: [...todos], columns: [{ accessorKey: 'text' }] });
  return table.getRowModel().rows.length;
}

const column = createColumnHelper<Todo>();
const keyColumns = [column.accessor('text', { header: 'Text' }), column.accessor('done', {})];

export function HelperKeys() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ getCoreRowModel: getCoreRowModel(), data: [...todos], columns: keyColumns });
  return table.getRowModel().rows.length;
}

const cellColumns: ColumnDef<Todo>[] = [{ id: 'text', cell: (info) => info.row.original.text }];

export function CellReads() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ getCoreRowModel: getCoreRowModel(), data: [...todos], columns: cellColumns });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

export function Legacy() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ data: [...todos], columns: [{ accessorKey: 'text' }], getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}

const fnColumns = [column.accessor((todo) => todo.author?.name, { id: 'author' })];

export function HelperFn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ getCoreRowModel: getCoreRowModel(), data: [...todos], columns: fnColumns });
  return table.getRowModel().rows.length;
}

// Either list of this module, chosen by a prop: each is followed, as when it is given alone.
export function ChosenColumns({ wide }: { wide: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ getCoreRowModel: getCoreRowModel(), data: [...todos], columns: wide ? cellColumns : doneColumns });
  return table.getRowModel().rows.length;
}
