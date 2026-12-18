import { Bar, plot } from 'chart-rows';
import { startQuery } from '../graphql';

// A dataset's `parsing` names the keys the chart reads each item by: those fields are selected. Was: TACTIQL1352 at the
// chart, and nothing selected.
export function Parsed() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ label: 'Todos', data: todos, parsing: { xAxisKey: 'text', yAxisKey: 'done' } }] }} />;
}
// A key written as a path follows it.
export function Path() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos, parsing: { xAxisKey: 'author.name', yAxisKey: 'done' } }] }} />;
}
// Beside the rows in a call's object too.
export function Called() {
  const todos = startQuery().todos();
  plot({ data: todos, parsing: { xAxisKey: 'text' } });
  return null;
}
// Said: a key near a field (TACTIQL1019), and one known only when the program runs (TACTIQL1013).
export function Misspelt() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos, parsing: { xAxisKey: 'txet', yAxisKey: 'done' } }] }} />;
}
export function Later({ field }: { field: string }) {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos, parsing: { xAxisKey: field, yAxisKey: 'done' } }] }} />;
}
// Said as before: `parsing: false`, no `parsing`, and the chart's own `options.parsing` (the chart reads the items by keys
// the compiler does not see beside them).
export function Unparsed() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos, parsing: false }] }} />;
}
export function Plain() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos }] }} />;
}
export function ChartWide() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos }] }} options={{ parsing: { xAxisKey: 'text' } }} />;
}
// Neither: a string record beside the rows whose values are no field and near none is not where keys go. Said as before,
// nothing selected.
export function Classes() {
  const todos = startQuery().todos();
  return <Bar data={{ datasets: [{ data: todos, classNames: { root: 'chart-root', bar: 'chart-bar' } }] }} />;
}
// Said: an item type with a field named by a default key (`x`) that `parsing` does not name: the chart may read it by that
// key, which the compiler does not see.
export function Defaulted() {
  const samples = startQuery().samples;
  return <Bar data={{ datasets: [{ data: samples, parsing: { yAxisKey: 'y' } }] }} />;
}
// Covered: `parsing` names each of them.
export function Covered() {
  const samples = startQuery().samples;
  return <Bar data={{ datasets: [{ data: samples, parsing: { xAxisKey: 'x', yAxisKey: 'y' } }] }} />;
}
