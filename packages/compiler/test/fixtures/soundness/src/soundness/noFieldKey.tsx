import { map, sortBy } from 'lodash';
import { Bar, BarChart } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// A string at a position known to take a key of the rows that names no field and is near none: TACTIQL1013 (it reads
// undefined at run time), as a later name of a path that is no field is. The call names something, so it is not one
// given the data whole (TACTIQL1352).
// At a name position (lodash's `iteratee?: string`).
export function NamePosition() {
  return <p>{map(startQuery().todos({ limit: 1 }), 'zzzz').join(', ')}</p>;
}
// At a key position (lodash's `ListIteratee<T>`).
export function KeyPosition() {
  return <p>{sortBy(startQuery().todos({ limit: 2 }), 'zzzz').length}</p>;
}
// A child's key typed by its own type parameter (recharts' `DataKey<T>`): the chart's other key selected.
export function ChartKey() {
  return (
    <BarChart data={startQuery().todos({ limit: 3 })}>
      <Bar dataKey="done" />
      <Bar dataKey="zzzz" />
    </BarChart>
  );
}
// Not said: a name of the rows' own type, or as near to one as to a field (the code's), at a name position, a key
// position or a chart's key; and a string in a list, which may be a value.
export function RowsOwn() {
  const rows = startQuery().todos({ limit: 4 }) as (Todo & { texts: number })[];
  return <p>{map(rows, 'texts').join(', ')}{sortBy(rows, 'textz').length}</p>;
}
export function RowsOwnKey() {
  const rows = startQuery().todos({ limit: 5 }) as (Todo & { texts: number })[];
  return (
    <BarChart data={rows}>
      <Bar dataKey="text" />
      <Bar dataKey="texts" />
    </BarChart>
  );
}
export function InList() {
  return <p>{sortBy(startQuery().todos({ limit: 6 }), ['zzzz']).length}</p>;
}
