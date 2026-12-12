import { sortBy } from 'lodash';
import { FunctionGrid, Grid, type ColDef, type GridProps } from 'class-grid';
import { startQuery, type Todo } from '../graphql';

// A spread the compiler cannot read (a parameter of the whole props, or of a call's arguments) holding schema data: a
// diagnostic at the spread's value, never rows left unselected. Was: nothing said, and nothing of the columns selected.
function Whole(props: GridProps<Todo>) {
  return <Grid<Todo> {...props} />;
}
export function WholeUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <Whole rowData={[...todos]} columnDefs={[{ field: 'text' }]} />;
}
function WholeFn(props: GridProps<Todo>) {
  return <FunctionGrid<Todo> {...props} />;
}
export function WholeFnUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <WholeFn rowData={[...todos]} columnDefs={[{ field: 'text' }]} />;
}

// The columns a parameter, the rows in its rest.
function Split({ columnDefs, ...rest }: { columnDefs: ColDef<Todo>[]; rowData: Todo[] }) {
  return <Grid<Todo> columnDefs={columnDefs} {...rest} />;
}
export function SplitUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <Split columnDefs={[{ field: 'done' }]} rowData={[...todos]} />;
}
function SplitFn({ columnDefs, ...rest }: { columnDefs: ColDef<Todo>[]; rowData: Todo[] }) {
  return <FunctionGrid<Todo> columnDefs={columnDefs} {...rest} />;
}
export function SplitFnUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <SplitFn columnDefs={[{ field: 'done' }]} rowData={[...todos]} />;
}

// A library call's arguments spread from a parameter.
function sorted(args: [readonly Todo[], 'done']) {
  return sortBy(...args);
}
export function ArgsUser() {
  const todos = startQuery().todos({ limit: 3 });
  return sorted([todos, 'done']).length;
}
