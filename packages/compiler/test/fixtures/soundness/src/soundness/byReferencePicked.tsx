import { sortBy } from 'lodash';
import fp from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';
import { key_c as libKey, cmp_c as libCmp } from './byReferencePickedLib';

// A function of the project typed Pick<Todo, 'text'>, handed by name where rows go: followed as if called with the row.
function applyAll<T>(xs: readonly T[], f: (x: T) => string) {
  return xs.map(f);
}
function renderAll(xs: readonly Todo[], f: (x: Todo) => string) {
  return xs.map(f);
}
const key = (t: Pick<Todo, 'text'>): string => t.text;
const pred = (t: Pick<Todo, 'text'>): boolean => t.text.length > 0;
const cmp = (a: Pick<Todo, 'text'>, b: Pick<Todo, 'text'>): number => a.text.localeCompare(b.text);
const red = (acc: string, t: Pick<Todo, 'text'>): string => acc + t.text;
const flat = (t: Pick<Todo, 'text'>): string[] => [t.text];
const each = (t: Pick<Todo, 'text'>): void => { console.info(t.text); };
const row = (t: Pick<Todo, 'text'>): React.JSX.Element => <li>{t.text}</li>;
const helpers = { key, cmp };

export function MapByName() {
  return startQuery().todos({ limit: 2 }).map(key).join();
}
export function FilterByName() {
  return startQuery().todos({ limit: 2 }).filter(pred).length;
}
export function FindByName() {
  return startQuery().todos({ limit: 2 }).find(pred)?.id;
}
export function SomeByName() {
  return startQuery().todos({ limit: 2 }).some(pred);
}
export function EveryByName() {
  return startQuery().todos({ limit: 2 }).every(pred);
}
export function ForEachByName() {
  startQuery().todos({ limit: 2 }).forEach(each);
}
export function FlatMapByName() {
  return startQuery().todos({ limit: 2 }).flatMap(flat).length;
}
export function ReduceByName() {
  return startQuery().todos({ limit: 2 }).reduce(red, '');
}
export function SortByName() {
  return [...startQuery().todos({ limit: 2 })].sort(cmp).length;
}
export function ToSortedByName() {
  return startQuery().todos({ limit: 2 }).toSorted(cmp).length;
}
export function ArrayFromByName() {
  return Array.from(startQuery().todos({ limit: 2 }), key).join();
}
export function LodashFirstByName() {
  return sortBy(startQuery().todos({ limit: 2 }), key).length;
}
export function JsxByName() {
  return <ul>{startQuery().todos({ limit: 2 }).map(row)}</ul>;
}
export function HeldByName() {
  return startQuery().todos({ limit: 2 }).map(helpers.key).join();
}
export function HeldSortByName() {
  return startQuery().todos({ limit: 2 }).toSorted(helpers.cmp).length;
}
export function ImportedByName() {
  return startQuery().todos({ limit: 2 }).map(libKey).join();
}
export function ImportedSortByName() {
  return startQuery().todos({ limit: 2 }).toSorted(libCmp).length;
}
export function CalledByName() {
  return startQuery().todos({ limit: 2 }).map((t) => key(t)).join();
}
export function CalledFindByName() {
  return startQuery().todos({ limit: 2 }).find((t) => pred(t))?.id;
}
export function LodashLastBothByName() {
  return fp.sortBy(key, startQuery().todos({ limit: 2 })).length;
}
export function ProjectGenericByName() {
  return applyAll(startQuery().todos({ limit: 2 }), key).join();
}
export function ProjectFixedByName() {
  return renderAll(startQuery().todos({ limit: 2 }), key).join();
}
