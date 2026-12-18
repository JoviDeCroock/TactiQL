import { groupBy, map, orderBy, sortBy } from 'lodash';
import { Bar, BarChart } from 'recharts';
import { startQuery } from '../graphql';

// A string at a position the library reads as a key of the rows that names no field of them, with a field near it:
// TACTIQL1019, naming that field, with a fix that writes it (a suggestion, not applied by `check --fix`).
// A bare key of lodash's iteratee: one swap from `text`.
export function Swapped() {
  return <p>{sortBy(startQuery().todos({ limit: 1 }), 'txet').length}</p>;
}
// Three letters, one left out: `done`.
export function Short() {
  return <p>{Object.keys(groupBy(startQuery().todos({ limit: 2 }), 'dne')).length}</p>;
}
// Only the case differs: `text`.
export function CaseOnly() {
  return <p>{orderBy(startQuery().todos({ limit: 3 }), 'Text').length}</p>;
}
// Five letters, two edits: `author`.
export function TwoEdits() {
  return <p>{sortBy(startQuery().todos({ limit: 4 }), 'aothr').length}</p>;
}
// A path whose second name is misspelt (TACTIQL1013 before): `author.name`, the rest of the path kept.
export function PathSegment() {
  return <p>{map(startQuery().todos({ limit: 5 }), 'author.nmae').join(', ')}</p>;
}
// Longer names: two edits at eleven letters, three at twelve.
export function LongTwo() {
  return <p>{sortBy([startQuery().todoPages({ first: 1 }).pageInfo], 'endCursorAt').length}</p>;
}
export function LongThree() {
  return <p>{sortBy([startQuery().todoPages({ first: 2 }).pageInfo], 'endCursorAtX').length}</p>;
}
// As near to two fields of the rows (`done` of Todo, `todos` of User): both named, no fix.
export function Tie() {
  return <p>{sortBy(startQuery().search({ text: 'a' }), 'donos').length}</p>;
}
// A child's key typed by its own type parameter (recharts' `DataKey<T>`): `text`, and the chart's other keys selected.
export function ChartKey() {
  return (
    <BarChart data={startQuery().todos({ limit: 6 })}>
      <Bar dataKey="done" />
      <Bar dataKey="txet" />
    </BarChart>
  );
}
// At a name position (lodash's `map(todos, 'txet')` resolves to `iteratee?: string`): a string whose first name is no field
// is kept out of the names the call selects, and said before the call is taken for one given the data whole (TACTIQL1352).
export function NamePosition() {
  return <p>{map(startQuery().todos({ limit: 7 }), 'txet').join(', ')}</p>;
}
