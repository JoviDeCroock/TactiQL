import { sortBy } from 'lodash';
import fp from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';
import { key_f as libKey, cmp_f as libCmp } from './byReferenceAnyLib';

// A function of the project typed any (TACTIQL1160), handed by name where rows go: followed as if called with the row.
function applyAll<T>(xs: readonly T[], f: (x: T) => string) {
  return xs.map(f);
}
function renderAll(xs: readonly Todo[], f: (x: Todo) => string) {
  return xs.map(f);
}

export function MapByName() {
  const key = (t: any): string => t.text;
  return startQuery().todos({ limit: 2 }).map(key).join();
}
export function FilterByName() {
  const pred = (t: any): boolean => t.text.length > 0;
  return startQuery().todos({ limit: 2 }).filter(pred).length;
}
export function FindByName() {
  const pred = (t: any): boolean => t.text.length > 0;
  return startQuery().todos({ limit: 2 }).find(pred)?.id;
}
export function SomeByName() {
  const pred = (t: any): boolean => t.text.length > 0;
  return startQuery().todos({ limit: 2 }).some(pred);
}
export function EveryByName() {
  const pred = (t: any): boolean => t.text.length > 0;
  return startQuery().todos({ limit: 2 }).every(pred);
}
export function ForEachByName() {
  const each = (t: any): void => { console.info(t.text); };
  startQuery().todos({ limit: 2 }).forEach(each);
}
export function FlatMapByName() {
  const flat = (t: any): string[] => [t.text];
  return startQuery().todos({ limit: 2 }).flatMap(flat).length;
}
export function ReduceByName() {
  const red = (acc: string, t: any): string => acc + t.text;
  return startQuery().todos({ limit: 2 }).reduce(red, '');
}
export function SortByName() {
  const cmp = (a: any, b: any): number => a.text.localeCompare(b.text);
  return [...startQuery().todos({ limit: 2 })].sort(cmp).length;
}
export function ToSortedByName() {
  const cmp = (a: any, b: any): number => a.text.localeCompare(b.text);
  return startQuery().todos({ limit: 2 }).toSorted(cmp).length;
}
export function ArrayFromByName() {
  const key = (t: any): string => t.text;
  return Array.from(startQuery().todos({ limit: 2 }), key).join();
}
export function LodashFirstByName() {
  const key = (t: any): string => t.text;
  return sortBy(startQuery().todos({ limit: 2 }), key).length;
}
export function JsxByName() {
  const row = (t: any): React.JSX.Element => <li>{t.text}</li>;
  return <ul>{startQuery().todos({ limit: 2 }).map(row)}</ul>;
}
export function HeldByName() {
  const key = (t: any): string => t.text;
  const cmp = (a: any, b: any): number => a.text.localeCompare(b.text);
  const helpers = { key, cmp };
  return startQuery().todos({ limit: 2 }).map(helpers.key).join();
}
export function HeldSortByName() {
  const key = (t: any): string => t.text;
  const cmp = (a: any, b: any): number => a.text.localeCompare(b.text);
  const helpers = { key, cmp };
  return startQuery().todos({ limit: 2 }).toSorted(helpers.cmp).length;
}
export function ImportedByName() {
  return startQuery().todos({ limit: 2 }).map(libKey).join();
}
export function ImportedSortByName() {
  return startQuery().todos({ limit: 2 }).toSorted(libCmp).length;
}
export function CalledByName() {
  const key = (t: any): string => t.text;
  return startQuery().todos({ limit: 2 }).map((t) => key(t)).join();
}
export function CalledFindByName() {
  const pred = (t: any): boolean => t.text.length > 0;
  return startQuery().todos({ limit: 2 }).find((t) => pred(t))?.id;
}
export function LodashLastBothByName() {
  const key = (t: any): string => t.text;
  return fp.sortBy(key, startQuery().todos({ limit: 2 })).length;
}
export function ProjectGenericByName() {
  const key = (t: any): string => t.text;
  return applyAll(startQuery().todos({ limit: 2 }), key).join();
}
export function ProjectFixedByName() {
  const key = (t: any): string => t.text;
  return renderAll(startQuery().todos({ limit: 2 }), key).join();
}
