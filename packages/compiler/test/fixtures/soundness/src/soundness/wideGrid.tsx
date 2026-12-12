import { WideGrid, type ColDef } from 'class-grid';
import { startQuery, type Todo } from '../graphql';

// A grid declared as a const typed by its call signatures (MUI X's `declare const DataGrid: DataGridComponent`) is a
// package's component: a const of columns handed to it is opened as if written in place. Was: TACTIQL1055 at the const, taken
// for a list the component may write.
const columns: ColDef<Todo>[] = [{ field: 'text', valueGetter: (params) => params.data?.done }];
export function Held() {
  const todos = startQuery().todos({ limit: 3 });
  return <WideGrid<Todo> rowData={[...todos]} columnDefs={columns} />;
}
export function Inline() {
  const todos = startQuery().todos({ limit: 3 });
  return <WideGrid<Todo> rowData={[...todos]} columnDefs={[{ field: 'done' }]} />;
}
