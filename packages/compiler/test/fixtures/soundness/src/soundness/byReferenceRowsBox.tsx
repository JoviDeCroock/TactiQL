import { sortBy } from 'lodash';
import fp from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';
import { keyBox_a, cmpBox_a, keyBox_b, cmpBox_b, keyBox_c, cmpBox_c, keyBox_d, cmpBox_d, keyBox_e, cmpBox_e, keyBox_f, cmpBox_f, keyBox_u, cmpBox_u, keyBox_h, cmpBox_h } from './byReferenceRowsBoxLib';

// Rows that are an object literal holding the data, handed by name to a function of the project: followed as if called with the row.
type Row = { todo: Todo };
function applyAll<T>(xs: readonly T[], f: (x: T) => string) {
  return xs.map(f);
}
function renderAll(xs: readonly Row[], f: (x: Row) => string) {
  return xs.map(f);
}
const readText = (x: { text: string }) => x.text;
const key_a = (t: { todo: { text: string } }): string => t.todo.text;
const pred_a = (t: { todo: { text: string } }): boolean => t.todo.text.length > 0;
const cmp_a = (a: { todo: { text: string } }, b: { todo: { text: string } }): number => a.todo.text.localeCompare(b.todo.text);
const red_a = (acc: string, t: { todo: { text: string } }): string => acc + t.todo.text;
const flat_a = (t: { todo: { text: string } }): string[] => [t.todo.text];
const each_a = (t: { todo: { text: string } }): void => { console.info(t.todo.text); };
const row_a = (t: { todo: { text: string } }): React.JSX.Element => <li>{t.todo.text}</li>;
const helpers_a = { key: key_a, cmp: cmp_a };
const key_b = <U extends { text: string }>(t: { todo: U }): string => t.todo.text;
const pred_b = <U extends { text: string }>(t: { todo: U }): boolean => t.todo.text.length > 0;
const cmp_b = <U extends { text: string }>(a: { todo: U }, b: { todo: U }): number => a.todo.text.localeCompare(b.todo.text);
const red_b = <U extends { text: string }>(acc: string, t: { todo: U }): string => acc + t.todo.text;
const flat_b = <U extends { text: string }>(t: { todo: U }): string[] => [t.todo.text];
const each_b = <U extends { text: string }>(t: { todo: U }): void => { console.info(t.todo.text); };
const row_b = <U extends { text: string }>(t: { todo: U }): React.JSX.Element => <li>{t.todo.text}</li>;
const helpers_b = { key: key_b, cmp: cmp_b };
const key_c = (t: { todo: Pick<Todo, 'text'> }): string => t.todo.text;
const pred_c = (t: { todo: Pick<Todo, 'text'> }): boolean => t.todo.text.length > 0;
const cmp_c = (a: { todo: Pick<Todo, 'text'> }, b: { todo: Pick<Todo, 'text'> }): number => a.todo.text.localeCompare(b.todo.text);
const red_c = (acc: string, t: { todo: Pick<Todo, 'text'> }): string => acc + t.todo.text;
const flat_c = (t: { todo: Pick<Todo, 'text'> }): string[] => [t.todo.text];
const each_c = (t: { todo: Pick<Todo, 'text'> }): void => { console.info(t.todo.text); };
const row_c = (t: { todo: Pick<Todo, 'text'> }): React.JSX.Element => <li>{t.todo.text}</li>;
const helpers_c = { key: key_c, cmp: cmp_c };
const key_d = (t: { todo: Todo }): string => t.todo.text;
const pred_d = (t: { todo: Todo }): boolean => t.todo.text.length > 0;
const cmp_d = (a: { todo: Todo }, b: { todo: Todo }): number => a.todo.text.localeCompare(b.todo.text);
const red_d = (acc: string, t: { todo: Todo }): string => acc + t.todo.text;
const flat_d = (t: { todo: Todo }): string[] => [t.todo.text];
const each_d = (t: { todo: Todo }): void => { console.info(t.todo.text); };
const row_d = (t: { todo: Todo }): React.JSX.Element => <li>{t.todo.text}</li>;
const helpers_d = { key: key_d, cmp: cmp_d };
type Key_eFn = (t: { todo: { text: string } }) => string;
const key_e: Key_eFn = (t) => t.todo.text;
type Pred_eFn = (t: { todo: { text: string } }) => boolean;
const pred_e: Pred_eFn = (t) => t.todo.text.length > 0;
type Cmp_eFn = (a: { todo: { text: string } }, b: { todo: { text: string } }) => number;
const cmp_e: Cmp_eFn = (a, b) => a.todo.text.localeCompare(b.todo.text);
type Red_eFn = (acc: string, t: { todo: { text: string } }) => string;
const red_e: Red_eFn = (acc, t) => acc + t.todo.text;
type Flat_eFn = (t: { todo: { text: string } }) => string[];
const flat_e: Flat_eFn = (t) => [t.todo.text];
type Each_eFn = (t: { todo: { text: string } }) => void;
const each_e: Each_eFn = (t) => { console.info(t.todo.text); };
type Row_eFn = (t: { todo: { text: string } }) => React.JSX.Element;
const row_e: Row_eFn = (t) => <li>{t.todo.text}</li>;
const helpers_e = { key: key_e, cmp: cmp_e };
const key_u = (t: { todo: unknown }): string => (t.todo as { text: string }).text;
const pred_u = (t: { todo: unknown }): boolean => (t.todo as { text: string }).text.length > 0;
const cmp_u = (a: { todo: unknown }, b: { todo: unknown }): number => (a.todo as { text: string }).text.localeCompare((b.todo as { text: string }).text);
const red_u = (acc: string, t: { todo: unknown }): string => acc + (t.todo as { text: string }).text;
const flat_u = (t: { todo: unknown }): string[] => [(t.todo as { text: string }).text];
const each_u = (t: { todo: unknown }): void => { console.info((t.todo as { text: string }).text); };
const row_u = (t: { todo: unknown }): React.JSX.Element => <li>{(t.todo as { text: string }).text}</li>;
const helpers_u = { key: key_u, cmp: cmp_u };
const key_h = (t: { todo: { text: string } }): string => readText(t.todo);
const pred_h = (t: { todo: { text: string } }): boolean => readText(t.todo).length > 0;
const cmp_h = (a: { todo: { text: string } }, b: { todo: { text: string } }): number => readText(a.todo).localeCompare(readText(b.todo));
const red_h = (acc: string, t: { todo: { text: string } }): string => acc + readText(t.todo);
const flat_h = (t: { todo: { text: string } }): string[] => [readText(t.todo)];
const each_h = (t: { todo: { text: string } }): void => { console.info(readText(t.todo)); };
const row_h = (t: { todo: { text: string } }): React.JSX.Element => <li>{readText(t.todo)}</li>;
const helpers_h = { key: key_h, cmp: cmp_h };

export function MapStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_a).join();
}
export function FilterStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_a).length;
}
export function FindStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_a) ? 1 : 0;
}
export function SomeStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_a);
}
export function EveryStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_a);
}
export function ForEachStructural() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_a);
}
export function FlatMapStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_a).length;
}
export function ReduceStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_a, '');
}
export function SortStructural() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_a).length;
}
export function ToSortedStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_a).length;
}
export function ArrayFromStructural() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_a).join();
}
export function LodashFirstStructural() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_a).length;
}
export function LodashLastBothStructural() {
  return fp.sortBy(key_a, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxStructural() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_a)}</ul>;
}
export function HeldStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_a.key).join();
}
export function HeldSortStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_a.cmp).length;
}
export function ImportedStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_a).join();
}
export function ImportedSortStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_a).length;
}
export function CalledStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_a(t)).join();
}
export function CalledFindStructural() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_a(t)) ? 1 : 0;
}
export function ProjectGenericStructural() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_a).join();
}
export function ProjectFixedStructural() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_a).join();
}
export function MapGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_b).join();
}
export function FilterGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_b).length;
}
export function FindGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_b) ? 1 : 0;
}
export function SomeGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_b);
}
export function EveryGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_b);
}
export function ForEachGeneric() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_b);
}
export function FlatMapGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_b).length;
}
export function ReduceGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_b, '');
}
export function SortGeneric() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_b).length;
}
export function ToSortedGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_b).length;
}
export function ArrayFromGeneric() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_b).join();
}
export function LodashFirstGeneric() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_b).length;
}
export function LodashLastBothGeneric() {
  return fp.sortBy(key_b, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxGeneric() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_b)}</ul>;
}
export function HeldGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_b.key).join();
}
export function HeldSortGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_b.cmp).length;
}
export function ImportedGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_b).join();
}
export function ImportedSortGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_b).length;
}
export function CalledGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_b(t)).join();
}
export function CalledFindGeneric() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_b(t)) ? 1 : 0;
}
export function ProjectGenericGeneric() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_b).join();
}
export function ProjectFixedGeneric() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_b).join();
}
export function MapPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_c).join();
}
export function FilterPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_c).length;
}
export function FindPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_c) ? 1 : 0;
}
export function SomePicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_c);
}
export function EveryPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_c);
}
export function ForEachPicked() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_c);
}
export function FlatMapPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_c).length;
}
export function ReducePicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_c, '');
}
export function SortPicked() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_c).length;
}
export function ToSortedPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_c).length;
}
export function ArrayFromPicked() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_c).join();
}
export function LodashFirstPicked() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_c).length;
}
export function LodashLastBothPicked() {
  return fp.sortBy(key_c, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxPicked() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_c)}</ul>;
}
export function HeldPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_c.key).join();
}
export function HeldSortPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_c.cmp).length;
}
export function ImportedPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_c).join();
}
export function ImportedSortPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_c).length;
}
export function CalledPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_c(t)).join();
}
export function CalledFindPicked() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_c(t)) ? 1 : 0;
}
export function ProjectGenericPicked() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_c).join();
}
export function ProjectFixedPicked() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_c).join();
}
export function MapSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_d).join();
}
export function FilterSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_d).length;
}
export function FindSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_d) ? 1 : 0;
}
export function SomeSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_d);
}
export function EverySchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_d);
}
export function ForEachSchema() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_d);
}
export function FlatMapSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_d).length;
}
export function ReduceSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_d, '');
}
export function SortSchema() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_d).length;
}
export function ToSortedSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_d).length;
}
export function ArrayFromSchema() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_d).join();
}
export function LodashFirstSchema() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_d).length;
}
export function LodashLastBothSchema() {
  return fp.sortBy(key_d, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxSchema() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_d)}</ul>;
}
export function HeldSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_d.key).join();
}
export function HeldSortSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_d.cmp).length;
}
export function ImportedSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_d).join();
}
export function ImportedSortSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_d).length;
}
export function CalledSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_d(t)).join();
}
export function CalledFindSchema() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_d(t)) ? 1 : 0;
}
export function ProjectGenericSchema() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_d).join();
}
export function ProjectFixedSchema() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_d).join();
}
export function MapSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_e).join();
}
export function FilterSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_e).length;
}
export function FindSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_e) ? 1 : 0;
}
export function SomeSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_e);
}
export function EverySignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_e);
}
export function ForEachSignature() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_e);
}
export function FlatMapSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_e).length;
}
export function ReduceSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_e, '');
}
export function SortSignature() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_e).length;
}
export function ToSortedSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_e).length;
}
export function ArrayFromSignature() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_e).join();
}
export function LodashFirstSignature() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_e).length;
}
export function LodashLastBothSignature() {
  return fp.sortBy(key_e, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxSignature() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_e)}</ul>;
}
export function HeldSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_e.key).join();
}
export function HeldSortSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_e.cmp).length;
}
export function ImportedSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_e).join();
}
export function ImportedSortSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_e).length;
}
export function CalledSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_e(t)).join();
}
export function CalledFindSignature() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_e(t)) ? 1 : 0;
}
export function ProjectGenericSignature() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_e).join();
}
export function ProjectFixedSignature() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_e).join();
}
export function MapAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_f).join();
}
export function FilterAny() {
  const pred_f = (t: { todo: any }): boolean => t.todo.text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_f).length;
}
export function FindAny() {
  const pred_f = (t: { todo: any }): boolean => t.todo.text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_f) ? 1 : 0;
}
export function SomeAny() {
  const pred_f = (t: { todo: any }): boolean => t.todo.text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_f);
}
export function EveryAny() {
  const pred_f = (t: { todo: any }): boolean => t.todo.text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_f);
}
export function ForEachAny() {
  const each_f = (t: { todo: any }): void => { console.info(t.todo.text); };
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_f);
}
export function FlatMapAny() {
  const flat_f = (t: { todo: any }): string[] => [t.todo.text];
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_f).length;
}
export function ReduceAny() {
  const red_f = (acc: string, t: { todo: any }): string => acc + t.todo.text;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_f, '');
}
export function SortAny() {
  const cmp_f = (a: { todo: any }, b: { todo: any }): number => a.todo.text.localeCompare(b.todo.text);
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_f).length;
}
export function ToSortedAny() {
  const cmp_f = (a: { todo: any }, b: { todo: any }): number => a.todo.text.localeCompare(b.todo.text);
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_f).length;
}
export function ArrayFromAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_f).join();
}
export function LodashFirstAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_f).length;
}
export function LodashLastBothAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return fp.sortBy(key_f, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxAny() {
  const row_f = (t: { todo: any }): React.JSX.Element => <li>{t.todo.text}</li>;
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_f)}</ul>;
}
export function HeldAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  const cmp_f = (a: { todo: any }, b: { todo: any }): number => a.todo.text.localeCompare(b.todo.text);
  const helpers_f = { key: key_f, cmp: cmp_f };
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_f.key).join();
}
export function HeldSortAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  const cmp_f = (a: { todo: any }, b: { todo: any }): number => a.todo.text.localeCompare(b.todo.text);
  const helpers_f = { key: key_f, cmp: cmp_f };
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_f.cmp).length;
}
export function ImportedAny() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_f).join();
}
export function ImportedSortAny() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_f).length;
}
export function CalledAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_f(t)).join();
}
export function CalledFindAny() {
  const pred_f = (t: { todo: any }): boolean => t.todo.text.length > 0;
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_f(t)) ? 1 : 0;
}
export function ProjectGenericAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_f).join();
}
export function ProjectFixedAny() {
  const key_f = (t: { todo: any }): string => t.todo.text;
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_f).join();
}
export function MapUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_u).join();
}
export function FilterUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_u).length;
}
export function FindUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_u) ? 1 : 0;
}
export function SomeUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_u);
}
export function EveryUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_u);
}
export function ForEachUnknown() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_u);
}
export function FlatMapUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_u).length;
}
export function ReduceUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_u, '');
}
export function SortUnknown() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_u).length;
}
export function ToSortedUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_u).length;
}
export function ArrayFromUnknown() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_u).join();
}
export function LodashFirstUnknown() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_u).length;
}
export function LodashLastBothUnknown() {
  return fp.sortBy(key_u, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxUnknown() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_u)}</ul>;
}
export function HeldUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_u.key).join();
}
export function HeldSortUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_u.cmp).length;
}
export function ImportedUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_u).join();
}
export function ImportedSortUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_u).length;
}
export function CalledUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_u(t)).join();
}
export function CalledFindUnknown() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_u(t)) ? 1 : 0;
}
export function ProjectGenericUnknown() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_u).join();
}
export function ProjectFixedUnknown() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_u).join();
}
export function MapHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(key_h).join();
}
export function FilterHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).filter(pred_h).length;
}
export function FindHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find(pred_h) ? 1 : 0;
}
export function SomeHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).some(pred_h);
}
export function EveryHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).every(pred_h);
}
export function ForEachHandedOn() {
  startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).forEach(each_h);
}
export function FlatMapHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).flatMap(flat_h).length;
}
export function ReduceHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).reduce(red_h, '');
}
export function SortHandedOn() {
  return [...startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))].sort(cmp_h).length;
}
export function ToSortedHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmp_h).length;
}
export function ArrayFromHandedOn() {
  return Array.from(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_h).join();
}
export function LodashFirstHandedOn() {
  return sortBy(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_h).length;
}
export function LodashLastBothHandedOn() {
  return fp.sortBy(key_h, startQuery().todos({ limit: 2 }).map((todo) => ({ todo }))).length;
}
export function JsxHandedOn() {
  return <ul>{startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(row_h)}</ul>;
}
export function HeldHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(helpers_h.key).join();
}
export function HeldSortHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(helpers_h.cmp).length;
}
export function ImportedHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map(keyBox_h).join();
}
export function ImportedSortHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).toSorted(cmpBox_h).length;
}
export function CalledHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).map((t) => key_h(t)).join();
}
export function CalledFindHandedOn() {
  return startQuery().todos({ limit: 2 }).map((todo) => ({ todo })).find((t) => pred_h(t)) ? 1 : 0;
}
export function ProjectGenericHandedOn() {
  return applyAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_h).join();
}
export function ProjectFixedHandedOn() {
  return renderAll(startQuery().todos({ limit: 2 }).map((todo) => ({ todo })), key_h).join();
}
