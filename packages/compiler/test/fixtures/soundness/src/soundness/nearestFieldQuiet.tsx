import { find, sortBy } from 'lodash';
import { ListIndex } from 'keyed-search';
import { Bar, BarChart } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// Strings that are no misspelling of a field, or may be no name at all: no TACTIQL1019, whatever their nearest field.
// The value of lodash's `[key, value]` pair: data, not a name.
export function PairValue() {
  return <p>{find(startQuery().todos({ limit: 1 }), ['text', 'txet'])?.id}</p>;
}
// A list of iteratees, which may be such a pair: not known to be keys.
export function InList() {
  return <p>{sortBy(startQuery().todos({ limit: 2 }), ['txet']).length}</p>;
}
// A name of the rows' own type, which the code gave them (`texts`, near `text`): rows of schema data with more of their
// own, and plain rows made from it (`bodys`, near `body`). One as near to such a name as to a field (`textz`) is no
// misspelling of the field either; nor is a chart's key that names one (<Bar dataKey="texts">), which reads no field.
export function RowsOwnName() {
  const rows = startQuery().todos({ limit: 3 }).map((todo) => Object.assign(todo, { texts: todo.text.length }));
  return <p>{sortBy(rows, 'texts').length}{sortBy(rows, 'textz').length}</p>;
}
export function RowsOwnKey() {
  const rows = startQuery().todos({ limit: 4 }) as (Todo & { texts: number })[];
  return (
    <BarChart data={rows}>
      <Bar dataKey="text" />
      <Bar dataKey="texts" />
    </BarChart>
  );
}
const comments = () => startQuery().todos({ limit: 7 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment, bodys: comment.body.length }));
export function PlainRows() {
  return (
    <BarChart data={comments()}>
      <Bar dataKey="body" />
      <Bar dataKey="bodys" />
    </BarChart>
  );
}
// Too far for their length, so TACTIQL1013 (no field): two letters one edit off `id`, four letters two edits off `done`,
// six letters three edits off `author`, thirteen letters four edits off `endCursor`.
export function TooFar() {
  const todos = startQuery().todos({ limit: 5 });
  const pages = [startQuery().todoPages({ first: 3 }).pageInfo];
  return <p>{sortBy(todos, 'ix').length}{sortBy(todos, 'dnoo').length}{sortBy(todos, 'bxthxr').length}{sortBy(pages, 'endCursorsAtX').length}</p>;
}
// A string in a list of plain strings (minisearch's `fields: string[]`) may be no name: TACTIQL1352 as before.
export function PlainList(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 6 }), { fields: ['text', 'txet'] });
  return index.search(query).map((result) => result.id);
}
