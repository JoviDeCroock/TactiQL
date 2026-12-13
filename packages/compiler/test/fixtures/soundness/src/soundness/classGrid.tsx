import { FunctionGrid, Grid, type CellParams, type ColDef } from 'class-grid';
import { startQuery, type Todo } from '../graphql';
import { importedColumns } from './classGridColumns';

// Rows handed to a grid whose component is a generic class (`class Grid<TData> extends Component<GridProps<TData>>`, as
// AG Grid's is): what its columns name and read of a row is selected, as for a generic function component (`...Fn`).
// Was: nothing selected and nothing said for a class; the element resolves to `Component`'s constructor, whose type
// parameters are not the row's, and a const handed to a class's prop was taken for a list that may be written.
export function Field() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ field: 'text' }]} />;
}
export function FieldFn() {
  const todos = startQuery().todos({ limit: 3 });
  return <FunctionGrid<Todo> rowData={[...todos]} columnDefs={[{ field: 'text' }]} />;
}

// A path into the row (`'author.name'`), and an index of a list in one (`'author.todos.0'`: the item, whole).
export function Path() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ field: 'author.name' }, { field: 'author.todos.0' }]} />;
}

// The row's type taken from the props, with no type argument written.
export function Inferred() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid rowData={[...todos]} columnDefs={[{ field: 'done' }]} />;
}

// A renderer typed `any` by the library whose parameter is typed by the library's type of the row.
export function Rendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Done', cellRenderer: (params: CellParams<Todo>) => String(params.data?.done) }]} />;
}
export function RenderedFn() {
  const todos = startQuery().todos({ limit: 3 });
  return <FunctionGrid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Done', cellRenderer: (params: CellParams<Todo>) => String(params.data?.done) }]} />;
}

// A component of the module as the renderer, its props typed by the row.
function TextCell(props: CellParams<Todo>) {
  return <b>{props.data?.text}</b>;
}
export function ComponentRendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Text', cellRenderer: TextCell }]} />;
}

// Columns in a const of the module, and in another module.
const held: ColDef<Todo>[] = [{ field: 'text' }, { headerName: 'Author', valueGetter: (params) => params.data?.author?.name }];
export function Held() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={held} />;
}
export function HeldFn() {
  const todos = startQuery().todos({ limit: 3 });
  return <FunctionGrid<Todo> rowData={[...todos]} columnDefs={held} />;
}
export function Imported() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={importedColumns} />;
}

// The row's id, by a function of the grid's props.
export function RowId() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[]} getRowId={(params) => params.data.id} />;
}

// A renderer held in a const of the module.
const ArrowCell = (props: CellParams<Todo>) => <b>{props.data?.text}</b>;
export function ArrowRendered() {
  const todos = startQuery().todos({ limit: 3 });
  return <Grid<Todo> rowData={[...todos]} columnDefs={[{ headerName: 'Text', cellRenderer: ArrowCell }]} />;
}
