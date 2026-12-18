import type { Column } from 'data-grid';
import type { Todo } from '../graphql';

// A component and a function that add to the columns columnsChangedElsewhere.tsx hands them: found in this module's text,
// through the props parameter (`props.columns`) and through a parameter.
export function ColumnAdder(props: { columns: Column<Todo>[] }) {
  props.columns.push({ key: 'done', name: 'Done', renderCell: ({ row }) => String(row.done) });
  return null;
}
export function addColumn(columns: Column<Todo>[]) {
  columns.push({ key: 'done', name: 'Done', renderCell: ({ row }) => String(row.done) });
}
