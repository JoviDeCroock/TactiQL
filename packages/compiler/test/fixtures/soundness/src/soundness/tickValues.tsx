import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// A formatter recharts types `(value: any, index: number) => string` and calls with a value of the axis, not a row. Used
// only by a member no field of the schema is named by, called with plain values, or handed to a built-in that converts
// it to a primitive, it is never read into: on a row such a member is undefined, so no field is missed. (Was TACTIQL1352.)
export function ToFixed() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v) => v.toFixed(1)} />
      <Bar dataKey="done" />
    </BarChart>
  );
}
export function DateString() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v) => new Date(v).toLocaleDateString()} />
      <Bar dataKey="done" />
    </BarChart>
  );
}
export function Formatted() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v, index) => `${Math.round(v)} ${v.toLocaleString('en', { maximumFractionDigits: 1 })} ${index}`} />
      <Bar dataKey="done" />
    </BarChart>
  );
}
// The value a row, a field named on it: a read, followed where the parameter is typed as a row (and said where it is
// not, tickValuesErrors.tsx).
export function RowDate() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey={(todo: Todo) => new Date(todo.text).getTime()} />
      <Bar dataKey="done" />
    </BarChart>
  );
}
