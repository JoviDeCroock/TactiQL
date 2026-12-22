import { createColumnHelper, tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table';
import { getCoreRowModel, useLegacyTable } from '@tanstack/react-table/legacy';
import { startQuery, type Todo } from '../graphql';

const features = tableFeatures({});

const doneColumns: ColumnDef<typeof features, Todo>[] = [{ id: 'done', accessorFn: (todo) => todo.done }];

export function FnColumn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useTable({ features, data: todos, columns: doneColumns });
  return table.getRowModel().rows.length;
}

export function KeyColumn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useTable({ features, data: todos, columns: [{ accessorKey: 'text' }] });
  return table.getRowModel().rows.length;
}

const column = createColumnHelper<typeof features, Todo>();
const keyColumns = column.columns([column.accessor('text', { header: 'Text' }), column.accessor('done', {})]);

export function HelperKeys() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useTable({ features, data: todos, columns: keyColumns });
  return table.getRowModel().rows.length;
}

const cellColumns: ColumnDef<typeof features, Todo>[] = [{ id: 'text', cell: (info) => info.row.original.text }];

export function CellReads() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useTable({ features, data: todos, columns: cellColumns });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

export function Legacy() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useLegacyTable({ data: todos, columns: [{ accessorKey: 'text' }], getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.length;
}

const fnColumns = column.columns([column.accessor((todo) => todo.author?.name, { id: 'author' })]);

export function HelperFn() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useTable({ features, data: todos, columns: fnColumns });
  return table.getRowModel().rows.length;
}

// Either list of this module, chosen by a prop: each is followed, as when it is given alone.
export function ChosenColumns({ wide }: { wide: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  const table = useTable({ features, data: todos, columns: wide ? cellColumns : doneColumns });
  return table.getRowModel().rows.length;
}
