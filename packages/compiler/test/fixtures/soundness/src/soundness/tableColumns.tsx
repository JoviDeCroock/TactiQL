import { createColumnHelper, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { startQuery, type Todo } from '../graphql';

// The owner's table (feedback of Dec 11, #3): a column typed by the schema type reads what the
// table gives it. One diagnostic, naming what it reads, for the column and the columns handed on.
const helper = createColumnHelper<Todo>();
const columns = [
  helper.accessor('text', { header: 'Text' }),
  helper.accessor((todo) => todo.author?.name, { id: 'author', header: 'Author' }),
];

export function TodoTable() {
  const todos = startQuery().todos({ limit: 3 });
  const table = useReactTable({ data: [...todos], columns, getCoreRowModel: getCoreRowModel() });
  return <p>{table.getRowModel().rows.map((row) => String(row.getValue('author'))).join()}</p>;
}
