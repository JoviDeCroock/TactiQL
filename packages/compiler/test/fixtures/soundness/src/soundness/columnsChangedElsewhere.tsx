import { DataGrid, type Column } from 'data-grid';
import { startQuery, type Todo } from '../graphql';
import { addColumn, ColumnAdder } from './columnsChangedElsewhereParts';

// Columns handed to a component and to a function of another module that add to them: what they do is read in that
// module's text, and said here.
const changed: Column<Todo>[] = [{ key: 'text', name: 'Text', renderCell: ({ row }) => row.text }];
export function HandedToAdder() {
  const todos = startQuery().todos({ limit: 4 });
  return <><ColumnAdder columns={changed} /><DataGrid columns={changed} rows={todos} /></>;
}
const added: Column<Todo>[] = [{ key: 'text', name: 'Text', renderCell: ({ row }) => row.text }];
export function HandedToAdd() {
  const todos = startQuery().todos({ limit: 5 });
  addColumn(added);
  return <DataGrid columns={added} rows={todos} />;
}
