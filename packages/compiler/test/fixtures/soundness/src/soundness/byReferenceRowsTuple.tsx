import { sortBy } from 'lodash';
import fp from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';
import { keyTuple_a, cmpTuple_a, keyTuple_b, cmpTuple_b, keyTuple_c, cmpTuple_c, keyTuple_d, cmpTuple_d, keyTuple_e, cmpTuple_e, keyTuple_f, cmpTuple_f, keyTuple_u, cmpTuple_u, keyTuple_h, cmpTuple_h } from './byReferenceRowsTupleLib';

// Rows that are a tuple holding the data, handed by name to a function of the project: followed as if called with the row.
type Row = readonly [Todo, number];
function applyAll<T>(xs: readonly T[], f: (x: T) => string) {
  return xs.map(f);
}
function renderAll(xs: readonly Row[], f: (x: Row) => string) {
  return xs.map(f);
}
const readText = (x: { text: string }) => x.text;
const key_a = (t: readonly [{ text: string }, number]): string => t[0].text;
const pred_a = (t: readonly [{ text: string }, number]): boolean => t[0].text.length > 0;
const cmp_a = (a: readonly [{ text: string }, number], b: readonly [{ text: string }, number]): number => a[0].text.localeCompare(b[0].text);
const red_a = (acc: string, t: readonly [{ text: string }, number]): string => acc + t[0].text;
const flat_a = (t: readonly [{ text: string }, number]): string[] => [t[0].text];
const each_a = (t: readonly [{ text: string }, number]): void => { console.info(t[0].text); };
const row_a = (t: readonly [{ text: string }, number]): React.JSX.Element => <li>{t[0].text}</li>;
const helpers_a = { key: key_a, cmp: cmp_a };
const key_b = <U extends { text: string }>(t: readonly [U, number]): string => t[0].text;
const pred_b = <U extends { text: string }>(t: readonly [U, number]): boolean => t[0].text.length > 0;
const cmp_b = <U extends { text: string }>(a: readonly [U, number], b: readonly [U, number]): number => a[0].text.localeCompare(b[0].text);
const red_b = <U extends { text: string }>(acc: string, t: readonly [U, number]): string => acc + t[0].text;
const flat_b = <U extends { text: string }>(t: readonly [U, number]): string[] => [t[0].text];
const each_b = <U extends { text: string }>(t: readonly [U, number]): void => { console.info(t[0].text); };
const row_b = <U extends { text: string }>(t: readonly [U, number]): React.JSX.Element => <li>{t[0].text}</li>;
const helpers_b = { key: key_b, cmp: cmp_b };
const key_c = (t: readonly [Pick<Todo, 'text'>, number]): string => t[0].text;
const pred_c = (t: readonly [Pick<Todo, 'text'>, number]): boolean => t[0].text.length > 0;
const cmp_c = (a: readonly [Pick<Todo, 'text'>, number], b: readonly [Pick<Todo, 'text'>, number]): number => a[0].text.localeCompare(b[0].text);
const red_c = (acc: string, t: readonly [Pick<Todo, 'text'>, number]): string => acc + t[0].text;
const flat_c = (t: readonly [Pick<Todo, 'text'>, number]): string[] => [t[0].text];
const each_c = (t: readonly [Pick<Todo, 'text'>, number]): void => { console.info(t[0].text); };
const row_c = (t: readonly [Pick<Todo, 'text'>, number]): React.JSX.Element => <li>{t[0].text}</li>;
const helpers_c = { key: key_c, cmp: cmp_c };
const key_d = (t: readonly [Todo, number]): string => t[0].text;
const pred_d = (t: readonly [Todo, number]): boolean => t[0].text.length > 0;
const cmp_d = (a: readonly [Todo, number], b: readonly [Todo, number]): number => a[0].text.localeCompare(b[0].text);
const red_d = (acc: string, t: readonly [Todo, number]): string => acc + t[0].text;
const flat_d = (t: readonly [Todo, number]): string[] => [t[0].text];
const each_d = (t: readonly [Todo, number]): void => { console.info(t[0].text); };
const row_d = (t: readonly [Todo, number]): React.JSX.Element => <li>{t[0].text}</li>;
const helpers_d = { key: key_d, cmp: cmp_d };
type Key_eFn = (t: readonly [{ text: string }, number]) => string;
const key_e: Key_eFn = (t) => t[0].text;
type Pred_eFn = (t: readonly [{ text: string }, number]) => boolean;
const pred_e: Pred_eFn = (t) => t[0].text.length > 0;
type Cmp_eFn = (a: readonly [{ text: string }, number], b: readonly [{ text: string }, number]) => number;
const cmp_e: Cmp_eFn = (a, b) => a[0].text.localeCompare(b[0].text);
type Red_eFn = (acc: string, t: readonly [{ text: string }, number]) => string;
const red_e: Red_eFn = (acc, t) => acc + t[0].text;
type Flat_eFn = (t: readonly [{ text: string }, number]) => string[];
const flat_e: Flat_eFn = (t) => [t[0].text];
type Each_eFn = (t: readonly [{ text: string }, number]) => void;
const each_e: Each_eFn = (t) => { console.info(t[0].text); };
type Row_eFn = (t: readonly [{ text: string }, number]) => React.JSX.Element;
const row_e: Row_eFn = (t) => <li>{t[0].text}</li>;
const helpers_e = { key: key_e, cmp: cmp_e };
const key_u = (t: readonly [unknown, number]): string => (t[0] as { text: string }).text;
const pred_u = (t: readonly [unknown, number]): boolean => (t[0] as { text: string }).text.length > 0;
const cmp_u = (a: readonly [unknown, number], b: readonly [unknown, number]): number => (a[0] as { text: string }).text.localeCompare((b[0] as { text: string }).text);
const red_u = (acc: string, t: readonly [unknown, number]): string => acc + (t[0] as { text: string }).text;
const flat_u = (t: readonly [unknown, number]): string[] => [(t[0] as { text: string }).text];
const each_u = (t: readonly [unknown, number]): void => { console.info((t[0] as { text: string }).text); };
const row_u = (t: readonly [unknown, number]): React.JSX.Element => <li>{(t[0] as { text: string }).text}</li>;
const helpers_u = { key: key_u, cmp: cmp_u };
const key_h = (t: readonly [{ text: string }, number]): string => readText(t[0]);
const pred_h = (t: readonly [{ text: string }, number]): boolean => readText(t[0]).length > 0;
const cmp_h = (a: readonly [{ text: string }, number], b: readonly [{ text: string }, number]): number => readText(a[0]).localeCompare(readText(b[0]));
const red_h = (acc: string, t: readonly [{ text: string }, number]): string => acc + readText(t[0]);
const flat_h = (t: readonly [{ text: string }, number]): string[] => [readText(t[0])];
const each_h = (t: readonly [{ text: string }, number]): void => { console.info(readText(t[0])); };
const row_h = (t: readonly [{ text: string }, number]): React.JSX.Element => <li>{readText(t[0])}</li>;
const helpers_h = { key: key_h, cmp: cmp_h };

export function MapStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_a).join();
}
export function FilterStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_a).length;
}
export function FindStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_a) ? 1 : 0;
}
export function SomeStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_a);
}
export function EveryStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_a);
}
export function ForEachStructural() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_a);
}
export function FlatMapStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_a).length;
}
export function ReduceStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_a, '');
}
export function SortStructural() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_a).length;
}
export function ToSortedStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_a).length;
}
export function ArrayFromStructural() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_a).join();
}
export function LodashFirstStructural() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_a).length;
}
export function LodashLastBothStructural() {
  return fp.sortBy(key_a, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxStructural() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_a)}</ul>;
}
export function HeldStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_a.key).join();
}
export function HeldSortStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_a.cmp).length;
}
export function ImportedStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_a).join();
}
export function ImportedSortStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_a).length;
}
export function CalledStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_a(t)).join();
}
export function CalledFindStructural() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_a(t)) ? 1 : 0;
}
export function ProjectGenericStructural() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_a).join();
}
export function ProjectFixedStructural() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_a).join();
}
export function MapGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_b).join();
}
export function FilterGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_b).length;
}
export function FindGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_b) ? 1 : 0;
}
export function SomeGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_b);
}
export function EveryGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_b);
}
export function ForEachGeneric() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_b);
}
export function FlatMapGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_b).length;
}
export function ReduceGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_b, '');
}
export function SortGeneric() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_b).length;
}
export function ToSortedGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_b).length;
}
export function ArrayFromGeneric() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_b).join();
}
export function LodashFirstGeneric() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_b).length;
}
export function LodashLastBothGeneric() {
  return fp.sortBy(key_b, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxGeneric() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_b)}</ul>;
}
export function HeldGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_b.key).join();
}
export function HeldSortGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_b.cmp).length;
}
export function ImportedGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_b).join();
}
export function ImportedSortGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_b).length;
}
export function CalledGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_b(t)).join();
}
export function CalledFindGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_b(t)) ? 1 : 0;
}
export function ProjectGenericGeneric() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_b).join();
}
export function ProjectFixedGeneric() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_b).join();
}
export function MapPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_c).join();
}
export function FilterPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_c).length;
}
export function FindPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_c) ? 1 : 0;
}
export function SomePicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_c);
}
export function EveryPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_c);
}
export function ForEachPicked() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_c);
}
export function FlatMapPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_c).length;
}
export function ReducePicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_c, '');
}
export function SortPicked() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_c).length;
}
export function ToSortedPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_c).length;
}
export function ArrayFromPicked() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_c).join();
}
export function LodashFirstPicked() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_c).length;
}
export function LodashLastBothPicked() {
  return fp.sortBy(key_c, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxPicked() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_c)}</ul>;
}
export function HeldPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_c.key).join();
}
export function HeldSortPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_c.cmp).length;
}
export function ImportedPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_c).join();
}
export function ImportedSortPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_c).length;
}
export function CalledPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_c(t)).join();
}
export function CalledFindPicked() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_c(t)) ? 1 : 0;
}
export function ProjectGenericPicked() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_c).join();
}
export function ProjectFixedPicked() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_c).join();
}
export function MapSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_d).join();
}
export function FilterSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_d).length;
}
export function FindSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_d) ? 1 : 0;
}
export function SomeSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_d);
}
export function EverySchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_d);
}
export function ForEachSchema() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_d);
}
export function FlatMapSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_d).length;
}
export function ReduceSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_d, '');
}
export function SortSchema() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_d).length;
}
export function ToSortedSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_d).length;
}
export function ArrayFromSchema() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_d).join();
}
export function LodashFirstSchema() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_d).length;
}
export function LodashLastBothSchema() {
  return fp.sortBy(key_d, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxSchema() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_d)}</ul>;
}
export function HeldSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_d.key).join();
}
export function HeldSortSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_d.cmp).length;
}
export function ImportedSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_d).join();
}
export function ImportedSortSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_d).length;
}
export function CalledSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_d(t)).join();
}
export function CalledFindSchema() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_d(t)) ? 1 : 0;
}
export function ProjectGenericSchema() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_d).join();
}
export function ProjectFixedSchema() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_d).join();
}
export function MapSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_e).join();
}
export function FilterSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_e).length;
}
export function FindSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_e) ? 1 : 0;
}
export function SomeSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_e);
}
export function EverySignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_e);
}
export function ForEachSignature() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_e);
}
export function FlatMapSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_e).length;
}
export function ReduceSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_e, '');
}
export function SortSignature() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_e).length;
}
export function ToSortedSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_e).length;
}
export function ArrayFromSignature() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_e).join();
}
export function LodashFirstSignature() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_e).length;
}
export function LodashLastBothSignature() {
  return fp.sortBy(key_e, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxSignature() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_e)}</ul>;
}
export function HeldSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_e.key).join();
}
export function HeldSortSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_e.cmp).length;
}
export function ImportedSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_e).join();
}
export function ImportedSortSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_e).length;
}
export function CalledSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_e(t)).join();
}
export function CalledFindSignature() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_e(t)) ? 1 : 0;
}
export function ProjectGenericSignature() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_e).join();
}
export function ProjectFixedSignature() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_e).join();
}
export function MapAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_f).join();
}
export function FilterAny() {
  const pred_f = (t: readonly [any, number]): boolean => t[0].text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_f).length;
}
export function FindAny() {
  const pred_f = (t: readonly [any, number]): boolean => t[0].text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_f) ? 1 : 0;
}
export function SomeAny() {
  const pred_f = (t: readonly [any, number]): boolean => t[0].text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_f);
}
export function EveryAny() {
  const pred_f = (t: readonly [any, number]): boolean => t[0].text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_f);
}
export function ForEachAny() {
  const each_f = (t: readonly [any, number]): void => { console.info(t[0].text); };
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_f);
}
export function FlatMapAny() {
  const flat_f = (t: readonly [any, number]): string[] => [t[0].text];
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_f).length;
}
export function ReduceAny() {
  const red_f = (acc: string, t: readonly [any, number]): string => acc + t[0].text;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_f, '');
}
export function SortAny() {
  const cmp_f = (a: readonly [any, number], b: readonly [any, number]): number => a[0].text.localeCompare(b[0].text);
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_f).length;
}
export function ToSortedAny() {
  const cmp_f = (a: readonly [any, number], b: readonly [any, number]): number => a[0].text.localeCompare(b[0].text);
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_f).length;
}
export function ArrayFromAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_f).join();
}
export function LodashFirstAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_f).length;
}
export function LodashLastBothAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return fp.sortBy(key_f, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxAny() {
  const row_f = (t: readonly [any, number]): React.JSX.Element => <li>{t[0].text}</li>;
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_f)}</ul>;
}
export function HeldAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  const cmp_f = (a: readonly [any, number], b: readonly [any, number]): number => a[0].text.localeCompare(b[0].text);
  const helpers_f = { key: key_f, cmp: cmp_f };
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_f.key).join();
}
export function HeldSortAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  const cmp_f = (a: readonly [any, number], b: readonly [any, number]): number => a[0].text.localeCompare(b[0].text);
  const helpers_f = { key: key_f, cmp: cmp_f };
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_f.cmp).length;
}
export function ImportedAny() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_f).join();
}
export function ImportedSortAny() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_f).length;
}
export function CalledAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_f(t)).join();
}
export function CalledFindAny() {
  const pred_f = (t: readonly [any, number]): boolean => t[0].text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_f(t)) ? 1 : 0;
}
export function ProjectGenericAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_f).join();
}
export function ProjectFixedAny() {
  const key_f = (t: readonly [any, number]): string => t[0].text;
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_f).join();
}
export function MapUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_u).join();
}
export function FilterUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_u).length;
}
export function FindUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_u) ? 1 : 0;
}
export function SomeUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_u);
}
export function EveryUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_u);
}
export function ForEachUnknown() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_u);
}
export function FlatMapUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_u).length;
}
export function ReduceUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_u, '');
}
export function SortUnknown() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_u).length;
}
export function ToSortedUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_u).length;
}
export function ArrayFromUnknown() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_u).join();
}
export function LodashFirstUnknown() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_u).length;
}
export function LodashLastBothUnknown() {
  return fp.sortBy(key_u, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxUnknown() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_u)}</ul>;
}
export function HeldUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_u.key).join();
}
export function HeldSortUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_u.cmp).length;
}
export function ImportedUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_u).join();
}
export function ImportedSortUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_u).length;
}
export function CalledUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_u(t)).join();
}
export function CalledFindUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_u(t)) ? 1 : 0;
}
export function ProjectGenericUnknown() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_u).join();
}
export function ProjectFixedUnknown() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_u).join();
}
export function MapHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(key_h).join();
}
export function FilterHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).filter(pred_h).length;
}
export function FindHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find(pred_h) ? 1 : 0;
}
export function SomeHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).some(pred_h);
}
export function EveryHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).every(pred_h);
}
export function ForEachHandedOn() {
  startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).forEach(each_h);
}
export function FlatMapHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).flatMap(flat_h).length;
}
export function ReduceHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).reduce(red_h, '');
}
export function SortHandedOn() {
  return [...startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)].sort(cmp_h).length;
}
export function ToSortedHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmp_h).length;
}
export function ArrayFromHandedOn() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_h).join();
}
export function LodashFirstHandedOn() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_h).length;
}
export function LodashLastBothHandedOn() {
  return fp.sortBy(key_h, startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const)).length;
}
export function JsxHandedOn() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(row_h)}</ul>;
}
export function HeldHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(helpers_h.key).join();
}
export function HeldSortHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(helpers_h.cmp).length;
}
export function ImportedHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map(keyTuple_h).join();
}
export function ImportedSortHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).toSorted(cmpTuple_h).length;
}
export function CalledHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).map((t) => key_h(t)).join();
}
export function CalledFindHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const).find((t) => pred_h(t)) ? 1 : 0;
}
export function ProjectGenericHandedOn() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_h).join();
}
export function ProjectFixedHandedOn() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo, at) => [todo, at] as const), key_h).join();
}
