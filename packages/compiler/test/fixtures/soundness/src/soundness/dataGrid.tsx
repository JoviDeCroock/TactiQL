import { DataGrid, type Column } from 'data-grid';
import { startQuery, type Todo } from '../graphql';

// Rows handed to a grid whose cell functions get `{ row }` (react-data-grid's `renderCell`): what they read of the row
// is selected. Its columns are typed with `NoInfer<R>`, so a function written in the element gets `NoInfer<Todo>`, which
// is a Todo. Was: the const form selected nothing and said nothing; the inline forms were TACTIQL1001.
const columns: readonly Column<Todo>[] = [
  { key: 'text', name: 'Text', renderCell: ({ row }) => row.text },
  { key: 'done', name: 'Done', renderCell: ({ row }) => String(row.done) },
];
export function Held() {
  const todos = startQuery().todos({ limit: 3 });
  return <DataGrid columns={columns} rows={todos} />;
}
export function Inline() {
  const todos = startQuery().todos({ limit: 3 });
  return <DataGrid columns={[{ key: 'text', name: 'Text', renderCell: ({ row }) => row.text }]} rows={todos} />;
}
export function InlineProps() {
  const todos = startQuery().todos({ limit: 3 });
  return <DataGrid columns={[{ key: 'author', name: 'Author', renderCell: (props) => props.row.author?.name }]} rows={todos} />;
}
