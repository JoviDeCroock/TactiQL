import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery } from '../graphql';

declare function label(value: string | number): string;

// Read into, each: a field named on the value (`new Date(todo.text)`), a member that hands it or its keys back
// (`hasOwnProperty`), a key in brackets, a function handed to a member (it may be given rows), and the value handed to a
// function that is no built-in (it may hand a row back). TACTIQL1352.
export function RowDate() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey={(todo) => new Date(todo.text).getTime()} />
    </BarChart>
  );
}
export function Keys() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v) => String(v.hasOwnProperty('done'))} />
    </BarChart>
  );
}
export function Bracket() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v) => String(v['done'])} />
    </BarChart>
  );
}
export function Handed() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v) => v.map((todo: { done: boolean }) => todo.done).join()} />
    </BarChart>
  );
}
export function Labelled() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" tickFormatter={(v) => label(v)} />
    </BarChart>
  );
}
