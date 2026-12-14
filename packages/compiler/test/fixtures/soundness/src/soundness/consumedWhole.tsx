import { contains, doneAndMore, doneOnly, hold, keep, run, unparse, useEditor } from 'rows-out';
import { startQuery } from '../graphql';

// Said: the rows go where the package's type takes any item, nothing in the call names a field, and what it returns is a
// string, so whatever it reads of them is not seen. Was: silent.
export function Csv() {
  const todos = startQuery().todos();
  return <a href={unparse(todos)}>csv</a>;
}
// Said: given in an options object at the type parameter, with a result that holds no item. Was: silent.
export function Editor() {
  const todo = startQuery().todos()[0]!;
  const { register } = useEditor({ values: todo, mode: 'onBlur' });
  return <input {...register('text')} />;
}
// Quiet: what comes back holds the data, read where it is read.
export function Kept() {
  const todo = startQuery().todos()[0]!;
  const box = keep(todo);
  const [held] = hold(todo);
  return <p>{box.value.text} {held.done ? 'done' : ''}</p>;
}
// Quiet: an item compared with the rows, and the rows handed to a function the analysis follows.
export function Compared() {
  const todos = startQuery().todos();
  const first = todos[0]!;
  return <p>{String(contains(todos, first))} {run(todos, (rows) => rows.map((todo) => todo.author?.name).join())}</p>;
}
// A type parameter constrained to fields: those are what it reads, not left to this rule (selected where the constraint is
// taken). With an index signature beside them it may read any field: said here.
export function Constrained() {
  const todos = startQuery().todos();
  return <p>{doneOnly(todos)}</p>;
}
export function ConstrainedOpen() {
  const todos = startQuery().todos();
  return <p>{doneAndMore(todos)}</p>;
}
