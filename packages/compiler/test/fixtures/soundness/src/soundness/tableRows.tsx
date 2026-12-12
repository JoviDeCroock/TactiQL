import { createColumnHelper, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { startQuery } from '../graphql';

// The table's recipe: plain rows made from the query's data, columns typed by the row.
interface Row { id: string; text: string; author: string }

const helper = createColumnHelper<Row>();
const columns = [
  helper.accessor('text', { header: 'Text' }),
  helper.accessor('author', { header: 'Author' }),
];

export function TodoTable() {
  const todos = startQuery().todos({ limit: 3 });
  const rows = todos.map((todo): Row => ({ id: todo.id, text: todo.text, author: todo.author?.name ?? '' }));
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (row) => row.id });
  return <p>{table.getRowModel().rows.map((row) => String(row.getValue('author'))).join()}</p>;
}
