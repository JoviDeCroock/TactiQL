import { WideGrid, type WideGridProps } from 'class-grid';
import { startQuery, type Todo } from '../graphql';

// A component that spreads its props whole into the grid: one TACTIQL1007, at the spread. Was: a second at the caller's
// rows, for the same cause (its props have more members than the compiler looks into, so it has no slot for them).
function Whole(props: WideGridProps<Todo>) {
  return <WideGrid<Todo> {...props} />;
}
export function WholeUser() {
  const todos = startQuery().todos({ limit: 3 });
  return <Whole rows={todos} columnDefs={[{ field: 'text' }]} />;
}
