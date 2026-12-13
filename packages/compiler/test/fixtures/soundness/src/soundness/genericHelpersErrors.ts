import { startQuery, type Todo } from '../graphql';

// The app's own generic helpers whose body lets an element or a key go where the call cannot follow it.

// A row stored in module state through an alias, no cast and no any: what one call returns is another call's row.
let previous: object | undefined;
function swap<T extends object>(row: T): T {
  const box = [row];
  const alias: object[] = box;
  if (previous) alias[0] = previous;
  previous = row;
  return box[0]!;
}
export function SwapFirst() {
  const [first] = startQuery().todos({ limit: 1 });
  return swap(first!).id;
}
export function SwapSecond() {
  return swap(startQuery().todo({ id: '2' })!).text;
}

// A row pushed into an array the caller does not read and no reader is traced from.
export const seen: Todo[] = [];
function remember<T>(row: T, into: T[]): void {
  into.push(row);
}
export function PushUntracked() {
  const [first] = startQuery().todos({ limit: 1 });
  remember(first!, seen);
  return first!.id;
}

// The key is written through a widened alias: it reads text where the call says done.
function widened<T, K extends keyof T>(row: T, key: K): T[K] {
  const keys = [key];
  const alias: PropertyKey[] = keys;
  alias[0] = 'text';
  return row[keys[0]!];
}
export function WidenedKey() {
  const [first] = startQuery().todos({ limit: 1 });
  return widened(first!, 'done');
}

// A result mixed from the argument and a source nothing follows: the read of it is not fetched for that source.
const cache = new Map<string, unknown>();
function restore<T>(fallback: T): T {
  return (cache.get('last') ?? fallback) as T;
}
export function OpaqueMix() {
  const [first] = startQuery().todos({ limit: 1 });
  return restore(first!).text;
}
// A container the helper fills with what it is given and with a row it stored: what is read of it may be either, so the
// read keeps TACTIQL1001 rather than selecting on the list alone.
let kept: Todo | undefined;
export function Keep() {
  kept = startQuery().todo({ id: '3' })!;
  return kept.id;
}
function groupWithKept<T>(items: readonly T[], key: (item: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const item of items) (out[key(item)] ??= []).push(item);
  if (kept) out['kept'] = [kept as T];
  return out;
}
export function MixedGroup() {
  return Object.values(groupWithKept(startQuery().todos({ limit: 2 }), (todo) => todo.id)).flat().map((todo) => todo.text);
}
// A function the caller passes, whose parameter is not typed with T, given each row: it is not followed.
function visitAll<T extends object>(rows: readonly T[], visit: (row: object) => void) {
  for (const row of rows) visit(row);
}
export function VisitAll() {
  const todos = startQuery().todos({ limit: 2 });
  visitAll(todos, (row) => console.log(row));
  return todos.length;
}
// A helper that hands the row to another, which puts it into the array the first was given.
function putInto<T>(row: T, into: T[]) {
  into.push(row);
}
function relay<T>(row: T, into: T[]): T {
  putInto(row, into);
  return row;
}
export function Relayed() {
  return relay(startQuery().todo({ id: '1' })!, seen).text;
}
// The key copied into a list and read back: the compiler cannot tell it is the key the call gives.
function column<T, K extends keyof T>(rows: readonly T[], key: K) {
  const keys = [key];
  return rows.map((row) => row[keys[0]!]);
}
export function Column() {
  return column(startQuery().todos({ limit: 3 }), 'text').join(', ');
}
