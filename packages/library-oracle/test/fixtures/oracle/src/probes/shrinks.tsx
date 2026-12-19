import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

function Rows({ rows }: { rows: (Todo & { selected: boolean })[] }) {
  return <ul>{rows.map((row) => <li key={row.id}>{row.text} {row.selected ? 'x' : ''}</li>)}</ul>;
}
function ShowText(props: Todo) {
  return <p>{props.text}</p>;
}
function ShowAuthor(props: Todo & { extra?: number }) {
  return <p>{props.author?.name} {props.extra}</p>;
}
function ShowWhole({ todo }: { todo: Omit<Todo, 'id'> }) {
  return <p>{todo.text}</p>;
}
const authorName = (t: Todo) => t.author?.name ?? '';
const textOf = (t: Todo) => t.text;

export function RowsSelected() {
  const todos = startQuery().todos({ limit: 3 });
  const selected = true;
  return <Rows rows={todos.map((t) => ({ ...t, selected }))} />;
}
export function MapCopyThenMap() {
  const todos = startQuery().todos({ limit: 3 });
  return <p>{todos.map((t) => ({ ...t })).map(authorName).join(', ')}</p>;
}
export function MapCopyShallow() {
  const todos = startQuery().todos({ limit: 3 });
  return <p>{todos.map((t) => ({ ...t })).map(textOf).join(', ')}</p>;
}
export function SpreadProps() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowText {...todo} />;
}
export function SpreadPropsCopy() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowAuthor {...{ ...todo, extra: 1 }} />;
}
export function RestPassed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { id: _id, ...rest } = todo;
  return <ShowWhole todo={rest} />;
}
export function FilterMapCopy() {
  const todos = startQuery().todos({ limit: 3 });
  return <Rows rows={todos.filter(Boolean).map((t) => ({ ...t, selected: false }))} />;
}
