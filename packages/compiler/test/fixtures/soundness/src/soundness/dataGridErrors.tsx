import { DataGrid } from 'data-grid';
import { startQuery } from '../graphql';
import { importedColumns, leakyColumns } from './dataGridColumns';

// A cell function that returns its row whole: TACTIQL1001 at the row, naming the library that calls the function with it
// and the fix (plain rows), not "receive the data as a parameter", which the function already does.
export function Leaky() {
  const todos = startQuery().todos({ limit: 3 });
  return <DataGrid columns={[{ key: 'text', name: 'Text', renderCell: ({ row }) => row }]} rows={todos} />;
}

// Columns of another module: followed (text is selected), and TACTIQL1055 says what of its functions is not.
export function Imported() {
  const todos = startQuery().todos({ limit: 3 });
  return <DataGrid columns={importedColumns} rows={todos} />;
}

// A row handed on in another module's list: said once at the name that hands it here (was: a TACTIQL1001 placed in this module's
// text at the position of the other module's node).
export function LeakyImported() {
  const todos = startQuery().todos({ limit: 3 });
  return <DataGrid columns={leakyColumns} rows={todos} />;
}
