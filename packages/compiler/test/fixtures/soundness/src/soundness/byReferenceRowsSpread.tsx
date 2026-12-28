import { sortBy } from 'lodash';
import fp from 'lodash/fp';
import { startQuery, type Comment } from '../graphql';
import { keySpread_a, cmpSpread_a, keySpread_b, cmpSpread_b, keySpread_c, cmpSpread_c, keySpread_d, cmpSpread_d, keySpread_e, cmpSpread_e, keySpread_f, cmpSpread_f, keySpread_u, cmpSpread_u, keySpread_h, cmpSpread_h } from './byReferenceRowsSpreadLib';

// Rows that are a spread copy of the data, handed by name to a function of the project: followed as if called with the row.
type Row = Comment;
function applyAll<T>(xs: readonly T[], f: (x: T) => string) {
  return xs.map(f);
}
function renderAll(xs: readonly Row[], f: (x: Row) => string) {
  return xs.map(f);
}
const readBody = (x: { body: string }) => x.body;
const key_a = (t: { body: string }): string => t.body;
const pred_a = (t: { body: string }): boolean => t.body.length > 0;
const cmp_a = (a: { body: string }, b: { body: string }): number => a.body.localeCompare(b.body);
const red_a = (acc: string, t: { body: string }): string => acc + t.body;
const flat_a = (t: { body: string }): string[] => [t.body];
const each_a = (t: { body: string }): void => { console.info(t.body); };
const row_a = (t: { body: string }): React.JSX.Element => <li>{t.body}</li>;
const helpers_a = { key: key_a, cmp: cmp_a };
const key_b = <U extends { body: string }>(t: U): string => t.body;
const pred_b = <U extends { body: string }>(t: U): boolean => t.body.length > 0;
const cmp_b = <U extends { body: string }>(a: U, b: U): number => a.body.localeCompare(b.body);
const red_b = <U extends { body: string }>(acc: string, t: U): string => acc + t.body;
const flat_b = <U extends { body: string }>(t: U): string[] => [t.body];
const each_b = <U extends { body: string }>(t: U): void => { console.info(t.body); };
const row_b = <U extends { body: string }>(t: U): React.JSX.Element => <li>{t.body}</li>;
const helpers_b = { key: key_b, cmp: cmp_b };
const key_c = (t: Pick<Comment, 'body'>): string => t.body;
const pred_c = (t: Pick<Comment, 'body'>): boolean => t.body.length > 0;
const cmp_c = (a: Pick<Comment, 'body'>, b: Pick<Comment, 'body'>): number => a.body.localeCompare(b.body);
const red_c = (acc: string, t: Pick<Comment, 'body'>): string => acc + t.body;
const flat_c = (t: Pick<Comment, 'body'>): string[] => [t.body];
const each_c = (t: Pick<Comment, 'body'>): void => { console.info(t.body); };
const row_c = (t: Pick<Comment, 'body'>): React.JSX.Element => <li>{t.body}</li>;
const helpers_c = { key: key_c, cmp: cmp_c };
const key_d = (t: Comment): string => t.body;
const pred_d = (t: Comment): boolean => t.body.length > 0;
const cmp_d = (a: Comment, b: Comment): number => a.body.localeCompare(b.body);
const red_d = (acc: string, t: Comment): string => acc + t.body;
const flat_d = (t: Comment): string[] => [t.body];
const each_d = (t: Comment): void => { console.info(t.body); };
const row_d = (t: Comment): React.JSX.Element => <li>{t.body}</li>;
const helpers_d = { key: key_d, cmp: cmp_d };
type Key_eFn = (t: { body: string }) => string;
const key_e: Key_eFn = (t) => t.body;
type Pred_eFn = (t: { body: string }) => boolean;
const pred_e: Pred_eFn = (t) => t.body.length > 0;
type Cmp_eFn = (a: { body: string }, b: { body: string }) => number;
const cmp_e: Cmp_eFn = (a, b) => a.body.localeCompare(b.body);
type Red_eFn = (acc: string, t: { body: string }) => string;
const red_e: Red_eFn = (acc, t) => acc + t.body;
type Flat_eFn = (t: { body: string }) => string[];
const flat_e: Flat_eFn = (t) => [t.body];
type Each_eFn = (t: { body: string }) => void;
const each_e: Each_eFn = (t) => { console.info(t.body); };
type Row_eFn = (t: { body: string }) => React.JSX.Element;
const row_e: Row_eFn = (t) => <li>{t.body}</li>;
const helpers_e = { key: key_e, cmp: cmp_e };
const key_u = (t: unknown): string => (t as { body: string }).body;
const pred_u = (t: unknown): boolean => (t as { body: string }).body.length > 0;
const cmp_u = (a: unknown, b: unknown): number => (a as { body: string }).body.localeCompare((b as { body: string }).body);
const red_u = (acc: string, t: unknown): string => acc + (t as { body: string }).body;
const flat_u = (t: unknown): string[] => [(t as { body: string }).body];
const each_u = (t: unknown): void => { console.info((t as { body: string }).body); };
const row_u = (t: unknown): React.JSX.Element => <li>{(t as { body: string }).body}</li>;
const helpers_u = { key: key_u, cmp: cmp_u };
const key_h = (t: { body: string }): string => readBody(t);
const pred_h = (t: { body: string }): boolean => readBody(t).length > 0;
const cmp_h = (a: { body: string }, b: { body: string }): number => readBody(a).localeCompare(readBody(b));
const red_h = (acc: string, t: { body: string }): string => acc + readBody(t);
const flat_h = (t: { body: string }): string[] => [readBody(t)];
const each_h = (t: { body: string }): void => { console.info(readBody(t)); };
const row_h = (t: { body: string }): React.JSX.Element => <li>{readBody(t)}</li>;
const helpers_h = { key: key_h, cmp: cmp_h };

export function MapStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_a).join();
}
export function FilterStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_a).length;
}
export function FindStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_a) ? 1 : 0;
}
export function SomeStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_a);
}
export function EveryStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_a);
}
export function ForEachStructural() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_a);
}
export function FlatMapStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_a).length;
}
export function ReduceStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_a, '');
}
export function SortStructural() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_a).length;
}
export function ToSortedStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_a).length;
}
export function ArrayFromStructural() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_a).join();
}
export function LodashFirstStructural() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_a).length;
}
export function LodashLastBothStructural() {
  return fp.sortBy(key_a, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxStructural() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_a)}</ul>;
}
export function HeldStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_a.key).join();
}
export function HeldSortStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_a.cmp).length;
}
export function ImportedStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_a).join();
}
export function ImportedSortStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_a).length;
}
export function CalledStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_a(t)).join();
}
export function CalledFindStructural() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_a(t)) ? 1 : 0;
}
export function ProjectGenericStructural() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_a).join();
}
export function ProjectFixedStructural() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_a).join();
}
export function MapGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_b).join();
}
export function FilterGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_b).length;
}
export function FindGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_b) ? 1 : 0;
}
export function SomeGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_b);
}
export function EveryGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_b);
}
export function ForEachGeneric() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_b);
}
export function FlatMapGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_b).length;
}
export function ReduceGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_b, '');
}
export function SortGeneric() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_b).length;
}
export function ToSortedGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_b).length;
}
export function ArrayFromGeneric() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_b).join();
}
export function LodashFirstGeneric() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_b).length;
}
export function LodashLastBothGeneric() {
  return fp.sortBy(key_b, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxGeneric() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_b)}</ul>;
}
export function HeldGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_b.key).join();
}
export function HeldSortGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_b.cmp).length;
}
export function ImportedGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_b).join();
}
export function ImportedSortGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_b).length;
}
export function CalledGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_b(t)).join();
}
export function CalledFindGeneric() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_b(t)) ? 1 : 0;
}
export function ProjectGenericGeneric() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_b).join();
}
export function ProjectFixedGeneric() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_b).join();
}
export function MapPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_c).join();
}
export function FilterPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_c).length;
}
export function FindPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_c) ? 1 : 0;
}
export function SomePicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_c);
}
export function EveryPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_c);
}
export function ForEachPicked() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_c);
}
export function FlatMapPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_c).length;
}
export function ReducePicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_c, '');
}
export function SortPicked() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_c).length;
}
export function ToSortedPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_c).length;
}
export function ArrayFromPicked() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_c).join();
}
export function LodashFirstPicked() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_c).length;
}
export function LodashLastBothPicked() {
  return fp.sortBy(key_c, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxPicked() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_c)}</ul>;
}
export function HeldPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_c.key).join();
}
export function HeldSortPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_c.cmp).length;
}
export function ImportedPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_c).join();
}
export function ImportedSortPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_c).length;
}
export function CalledPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_c(t)).join();
}
export function CalledFindPicked() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_c(t)) ? 1 : 0;
}
export function ProjectGenericPicked() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_c).join();
}
export function ProjectFixedPicked() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_c).join();
}
export function MapSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_d).join();
}
export function FilterSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_d).length;
}
export function FindSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_d) ? 1 : 0;
}
export function SomeSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_d);
}
export function EverySchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_d);
}
export function ForEachSchema() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_d);
}
export function FlatMapSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_d).length;
}
export function ReduceSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_d, '');
}
export function SortSchema() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_d).length;
}
export function ToSortedSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_d).length;
}
export function ArrayFromSchema() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_d).join();
}
export function LodashFirstSchema() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_d).length;
}
export function LodashLastBothSchema() {
  return fp.sortBy(key_d, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxSchema() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_d)}</ul>;
}
export function HeldSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_d.key).join();
}
export function HeldSortSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_d.cmp).length;
}
export function ImportedSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_d).join();
}
export function ImportedSortSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_d).length;
}
export function CalledSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_d(t)).join();
}
export function CalledFindSchema() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_d(t)) ? 1 : 0;
}
export function ProjectGenericSchema() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_d).join();
}
export function ProjectFixedSchema() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_d).join();
}
export function MapSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_e).join();
}
export function FilterSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_e).length;
}
export function FindSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_e) ? 1 : 0;
}
export function SomeSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_e);
}
export function EverySignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_e);
}
export function ForEachSignature() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_e);
}
export function FlatMapSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_e).length;
}
export function ReduceSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_e, '');
}
export function SortSignature() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_e).length;
}
export function ToSortedSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_e).length;
}
export function ArrayFromSignature() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_e).join();
}
export function LodashFirstSignature() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_e).length;
}
export function LodashLastBothSignature() {
  return fp.sortBy(key_e, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxSignature() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_e)}</ul>;
}
export function HeldSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_e.key).join();
}
export function HeldSortSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_e.cmp).length;
}
export function ImportedSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_e).join();
}
export function ImportedSortSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_e).length;
}
export function CalledSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_e(t)).join();
}
export function CalledFindSignature() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_e(t)) ? 1 : 0;
}
export function ProjectGenericSignature() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_e).join();
}
export function ProjectFixedSignature() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_e).join();
}
export function MapAny() {
  const key_f = (t: any): string => t.body;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_f).join();
}
export function FilterAny() {
  const pred_f = (t: any): boolean => t.body.length > 0;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_f).length;
}
export function FindAny() {
  const pred_f = (t: any): boolean => t.body.length > 0;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_f) ? 1 : 0;
}
export function SomeAny() {
  const pred_f = (t: any): boolean => t.body.length > 0;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_f);
}
export function EveryAny() {
  const pred_f = (t: any): boolean => t.body.length > 0;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_f);
}
export function ForEachAny() {
  const each_f = (t: any): void => { console.info(t.body); };
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_f);
}
export function FlatMapAny() {
  const flat_f = (t: any): string[] => [t.body];
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_f).length;
}
export function ReduceAny() {
  const red_f = (acc: string, t: any): string => acc + t.body;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_f, '');
}
export function SortAny() {
  const cmp_f = (a: any, b: any): number => a.body.localeCompare(b.body);
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_f).length;
}
export function ToSortedAny() {
  const cmp_f = (a: any, b: any): number => a.body.localeCompare(b.body);
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_f).length;
}
export function ArrayFromAny() {
  const key_f = (t: any): string => t.body;
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_f).join();
}
export function LodashFirstAny() {
  const key_f = (t: any): string => t.body;
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_f).length;
}
export function LodashLastBothAny() {
  const key_f = (t: any): string => t.body;
  return fp.sortBy(key_f, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxAny() {
  const row_f = (t: any): React.JSX.Element => <li>{t.body}</li>;
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_f)}</ul>;
}
export function HeldAny() {
  const key_f = (t: any): string => t.body;
  const cmp_f = (a: any, b: any): number => a.body.localeCompare(b.body);
  const helpers_f = { key: key_f, cmp: cmp_f };
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_f.key).join();
}
export function HeldSortAny() {
  const key_f = (t: any): string => t.body;
  const cmp_f = (a: any, b: any): number => a.body.localeCompare(b.body);
  const helpers_f = { key: key_f, cmp: cmp_f };
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_f.cmp).length;
}
export function ImportedAny() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_f).join();
}
export function ImportedSortAny() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_f).length;
}
export function CalledAny() {
  const key_f = (t: any): string => t.body;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_f(t)).join();
}
export function CalledFindAny() {
  const pred_f = (t: any): boolean => t.body.length > 0;
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_f(t)) ? 1 : 0;
}
export function ProjectGenericAny() {
  const key_f = (t: any): string => t.body;
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_f).join();
}
export function ProjectFixedAny() {
  const key_f = (t: any): string => t.body;
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_f).join();
}
export function MapUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_u).join();
}
export function FilterUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_u).length;
}
export function FindUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_u) ? 1 : 0;
}
export function SomeUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_u);
}
export function EveryUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_u);
}
export function ForEachUnknown() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_u);
}
export function FlatMapUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_u).length;
}
export function ReduceUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_u, '');
}
export function SortUnknown() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_u).length;
}
export function ToSortedUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_u).length;
}
export function ArrayFromUnknown() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_u).join();
}
export function LodashFirstUnknown() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_u).length;
}
export function LodashLastBothUnknown() {
  return fp.sortBy(key_u, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxUnknown() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_u)}</ul>;
}
export function HeldUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_u.key).join();
}
export function HeldSortUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_u.cmp).length;
}
export function ImportedUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_u).join();
}
export function ImportedSortUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_u).length;
}
export function CalledUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_u(t)).join();
}
export function CalledFindUnknown() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_u(t)) ? 1 : 0;
}
export function ProjectGenericUnknown() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_u).join();
}
export function ProjectFixedUnknown() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_u).join();
}
export function MapHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(key_h).join();
}
export function FilterHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).filter(pred_h).length;
}
export function FindHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find(pred_h) ? 1 : 0;
}
export function SomeHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).some(pred_h);
}
export function EveryHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).every(pred_h);
}
export function ForEachHandedOn() {
  startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).forEach(each_h);
}
export function FlatMapHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).flatMap(flat_h).length;
}
export function ReduceHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).reduce(red_h, '');
}
export function SortHandedOn() {
  return [...startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))].sort(cmp_h).length;
}
export function ToSortedHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmp_h).length;
}
export function ArrayFromHandedOn() {
  return Array.from(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_h).join();
}
export function LodashFirstHandedOn() {
  return sortBy(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_h).length;
}
export function LodashLastBothHandedOn() {
  return fp.sortBy(key_h, startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment }))).length;
}
export function JsxHandedOn() {
  return <ul>{startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(row_h)}</ul>;
}
export function HeldHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(helpers_h.key).join();
}
export function HeldSortHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(helpers_h.cmp).length;
}
export function ImportedHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map(keySpread_h).join();
}
export function ImportedSortHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).toSorted(cmpSpread_h).length;
}
export function CalledHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).map((t) => key_h(t)).join();
}
export function CalledFindHandedOn() {
  return startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })).find((t) => pred_h(t)) ? 1 : 0;
}
export function ProjectGenericHandedOn() {
  return applyAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_h).join();
}
export function ProjectFixedHandedOn() {
  return renderAll(startQuery().todos({ limit: 2 }).flatMap((todo) => todo.comments).map((comment) => ({ ...comment })), key_h).join();
}
