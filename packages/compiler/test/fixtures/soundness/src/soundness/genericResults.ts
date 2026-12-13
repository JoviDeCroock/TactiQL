import { startQuery } from '../graphql';

// The app's own generic helpers whose result holds what they were given: what is read of the result is selected
// on every source it can come from.
function groupBy<T>(items: readonly T[], key: (item: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const item of items) (out[key(item)] ??= []).push(item);
  return out;
}
function keyBy<T, K extends keyof T>(items: readonly T[], key: K): Record<string, T> {
  const out: Record<string, T> = {};
  for (const item of items) out[String(item[key])] = item;
  return out;
}
function choose<T>(a: T | undefined, make: () => T): T {
  return a ?? make();
}
function readVia<T, K extends keyof T>(item: T, key: K, other: () => K): T[K] {
  void key;
  return item[other()];
}

// What comes back holds the elements: what is read of it is selected on the list (done by the callback, text after).
export function GroupByCallback() {
  const groups = groupBy(startQuery().todos({ limit: 2 }), (todo) => (todo.done ? 'done' : 'open'));
  return Object.values(groups).flat().map((todo) => todo.text);
}
export function KeyBy() {
  const byId = keyBy(startQuery().todos({ limit: 2 }), 'id');
  return [byId['1']?.text, byId['2']?.text];
}
// A callback that supplies an alternative T: what is read of the result is selected on both sources.
export function Choose() {
  const [first] = startQuery().todos({ limit: 1 });
  return choose(first, () => startQuery().todo({ id: '2' })!).text;
}
// The key read comes from a callback, not from the key argument: text.
export function CallbackKey() {
  const [first] = startQuery().todos({ limit: 1 });
  return readVia(first!, 'done', () => 'text');
}
// The function that supplies the alternative declared in this module, not written in place: text on both sources.
const secondTodo = () => startQuery().todo({ id: '2' })!;
export function ChooseNamed() {
  const [first] = startQuery().todos({ limit: 1 });
  return choose(first, secondTodo).text;
}
// Through reduce: a new container as the accumulator (groups), no object (a sum), the first item (the largest).
function groupReduce<T>(items: readonly T[], key: (item: T) => string): Record<string, T[]> {
  return items.reduce<Record<string, T[]>>((out, item) => {
    (out[key(item)] ??= []).push(item);
    return out;
  }, {});
}
function countBy<T, K extends keyof T>(items: readonly T[], key: K): number {
  return items.reduce((count, item) => count + (item[key] ? 1 : 0), 0);
}
function maxBy<T, K extends keyof T>(items: readonly T[], key: K): T {
  return items.reduce((best, item) => (item[key] > best[key] ? item : best));
}
export function ReduceGroup() {
  return Object.values(groupReduce(startQuery().todos({ limit: 2 }), (todo) => todo.id)).flat().map((todo) => todo.text);
}
export function CountBy() {
  return countBy(startQuery().todos({ limit: 2 }), 'done');
}
export function MaxBy() {
  return maxBy(startQuery().todos({ limit: 2 }), 'done').text;
}
// A fallback the call does not pass (undefined): the first item, and nothing else to trace.
function firstOf<T>(items: readonly T[], fallback: T | undefined = undefined): T | undefined {
  return items.length > 0 ? items[0] : fallback;
}
// Items put into a container through a reduce over another list (the keys).
function zipBy<K extends string, V>(keys: readonly K[], values: readonly V[]): Record<K, V> {
  return keys.reduce((out, key, index) => {
    out[key] = values[index]!;
    return out;
  }, {} as Record<K, V>);
}
// A copy of the item without some of its fields.
function without<T, K extends keyof T>(row: T, keys: readonly K[]): Omit<T, K> {
  return keys.reduce((copy, key) => {
    delete copy[key];
    return copy;
  }, { ...row });
}
export function FirstOf() {
  return firstOf(startQuery().todos({ limit: 2 }))?.text;
}
export function ZipBy() {
  return Object.values(zipBy(['a', 'b'], startQuery().todos({ limit: 2 }))).map((todo) => todo.text);
}
export function Without() {
  const [first] = startQuery().todos({ limit: 1 });
  return without(first!, ['done']).text;
}
// Lists of the items made by mapping over another list, and a pair of lists built by reduce: text through them.
function chunks<T>(items: readonly T[], size: number): T[][] {
  return new Array(Math.ceil(items.length / size)).fill(null).map((_: null, index: number) => items.slice(index * size, index * size + size));
}
function forked<T>(items: readonly T[], test: (item: T) => boolean): [T[], T[]] {
  return items.reduce(
    (acc, item) => {
      const [yes, no] = acc;
      if (test(item)) return [[...yes, item], no];
      return [yes, [...no, item]];
    },
    [[], []] as [T[], T[]],
  );
}
export function Chunks() {
  return chunks(startQuery().todos({ limit: 2 }), 1).flat().map((todo) => todo.text);
}
export function Forked() {
  const [finished, open] = forked(startQuery().todos({ limit: 2 }), (todo) => todo.done);
  return [finished.map((todo) => todo.text), open.length];
}
