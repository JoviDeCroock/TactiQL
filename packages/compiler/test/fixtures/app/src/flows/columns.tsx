import { startQuery, type Todo } from '../graphql';

interface Column<T> {
  id: string;
  header: string;
  cell: (row: T) => unknown;
}

function DataTable({ rows, columns, rowKey }: { rows: readonly Todo[]; columns: readonly Column<Todo>[]; rowKey: (row: Todo) => string }) {
  return rows.map((row) => <tr key={rowKey(row)}>{columns.map((column) => <td key={column.id}>{column.cell(row)}</td>)}</tr>);
}

export function Orders() {
  const todos = startQuery().todos({});
  const columns: Column<Todo>[] = [
    { id: 'text', header: 'Text', cell: (todo) => todo.text },
    { id: 'author', header: 'Author', cell: (todo) => todo.author?.name },
  ];
  return <DataTable rows={todos} columns={columns} rowKey={(todo) => todo.id} />;
}

export function Inline() {
  const todos = startQuery().todos({});
  return <DataTable rows={todos} rowKey={(todo) => todo.id} columns={[{ id: 'done', header: 'Done', cell: (todo) => String(todo.done) }]} />;
}
