import { EmptyGrid, MaskGrid, PartialGrid, PickGrid, ReadonlyGrid, SimplifyGrid } from 'marker-grids';
import { startQuery } from '../graphql';

// A cell function whose row a library types with a type over the row's (`Readonly<R>`, `Partial<R>`, `R & {}`, a
// `Simplify<R>` that maps each field to itself): what it reads of the row is selected. Was: nothing, for each mapped one.
export function Readonly() {
  const todos = startQuery().todos({ limit: 3 });
  return <ReadonlyGrid rows={todos} cell={(row) => row.text} />;
}
export function Partial() {
  const todos = startQuery().todos({ limit: 3 });
  return <PartialGrid rows={todos} cell={(row) => row.done} />;
}
export function Empty() {
  const todos = startQuery().todos({ limit: 3 });
  return <EmptyGrid rows={todos} cell={(row) => row.text} />;
}
export function Simplify() {
  const todos = startQuery().todos({ limit: 3 });
  return <SimplifyGrid rows={todos} cell={(row) => row.done} />;
}
// One that keeps some of the fields (`Pick`): what the function reads of them.
export function Picked() {
  const todos = startQuery().todos({ limit: 3 });
  return <PickGrid rows={todos} cell={(row) => row.text} />;
}
// A type over the row's keys whose values are not its fields (`{ [K in keyof R]?: boolean }`) is no row: reading it
// selects nothing.
export function Masked() {
  const todos = startQuery().todos({ limit: 3 });
  return <MaskGrid rows={todos} cell={(row, shown) => (shown.done ? row.text : '')} />;
}
