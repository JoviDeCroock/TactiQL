import { useMemo, useState } from 'react';
import { Column, pick, subscribe, Table } from 'getter-table';
import { startQuery, type Todo } from '../graphql';

// Rows a table gets back from a getter typed any (react-virtualized's rowGetter): the fields its columns read by
// `dataKey`, or in a `cellRenderer` typed any, are not tied to the query. Was: silent, nothing selected.
const rowAt = (list: readonly Todo[], index: number) => list[index];

export function Indexed() {
  const todos = startQuery().todos();
  return <Table rowCount={todos.length} rowGetter={({ index }) => todos[index]}><Column dataKey="text" /></Table>;
}
export function Returns() {
  const todos = startQuery().todos();
  return <Table rowCount={todos.length} rowGetter={({ index }) => { if (index < 0) return todos[0]; return todos[index]; }} />;
}
export function Conditional() {
  const todos = startQuery().todos();
  return <Table rowCount={todos.length} rowGetter={({ index }) => (index ? todos[index] : todos[0])} />;
}
export function Helper() {
  const todos = startQuery().todos();
  return <Table rowCount={todos.length} rowGetter={({ index }) => rowAt(todos, index)}><Column dataKey="text" /></Table>;
}
export function Typed() {
  const todos = startQuery().todos();
  return (
    <Table rowCount={todos.length} rowGetter={({ index }) => todos[index]}>
      <Column dataKey="text" cellRenderer={({ rowData }: { rowData: Todo }) => rowData.text} />
    </Table>
  );
}
export function Named() {
  const todos = startQuery().todos();
  const getter = ({ index }: { index: number }) => todos[index];
  return <Table rowCount={todos.length} rowGetter={getter} />;
}
export function Unknown() {
  const todo = startQuery().todos()[0];
  pick(() => todo);
  return null;
}

// Quiet: a scalar, or the fields as a plain object (the fix), returned; a return type that names the data (useMemo,
// a state setter, then) or drops the value (an event handler, a listener typed (...args: any[]) => void).
export function Scalar() {
  const todos = startQuery().todos();
  return <Table rowCount={todos.length} rowGetter={({ index }) => todos[index]?.text} />;
}
export function Plain() {
  const todos = startQuery().todos();
  return <Table rowCount={todos.length} rowGetter={({ index }) => ({ text: todos[index]?.text })}><Column dataKey="text" /></Table>;
}
export function Kept() {
  const todos = startQuery().todos();
  const kept = useMemo(() => todos, [todos]);
  const [current, setCurrent] = useState<Todo | null>(null);
  void Promise.resolve(0).then(() => todos);
  subscribe(() => todos);
  return <button onClick={() => setCurrent(() => kept[0] ?? null)}>{current?.done ? 'done' : kept[0]?.text}</button>;
}
