import type { ComponentProps } from 'react';
import { Bar, BarChart } from 'recharts';
import { plot, sortRows, store, track } from 'any-chart';
import { startQuery, type Todo } from '../graphql';

// Schema data handed to a function or component of the project at a place typed loosely, whose body hands it where
// the compiler cannot see what is read: to a package that takes any value (TACTIQL1352, at the hand-off), or to a
// reader of every field (TACTIQL1351). Each was a warning that fell quiet once anything else was read (TACTIQL1096),
// or nothing at all.

function send(x: unknown) {
  return track(x);
}

export function ToPackage() {
  const one = startQuery().todo({ id: '1' });
  return one && send(one);
}

// The text read beside it does not make up for what the package may read.
export function ToPackageRead() {
  const one = startQuery().todo({ id: '1' });
  return one && [send(one), one.text];
}

export function ToPackageMapped() {
  return startQuery().todos({ limit: 5 }).map(send);
}

export function ToPackageInline() {
  return startQuery().todos({ limit: 5 }).map((row: unknown) => track(row));
}

function keep(x: unknown) {
  return store('todo', x as object);
}

export function CastInsideToPackage() {
  const one = startQuery().todo({ id: '1' });
  return one && keep(one);
}

function copy(x: unknown) {
  return track({ ...(x as object) });
}

export function SpreadToPackage() {
  const one = startQuery().todo({ id: '1' });
  return one && copy(one);
}

function sendObject(x: object) {
  return track(x);
}

export function ObjectToPackage() {
  const one = startQuery().todo({ id: '1' });
  return one && sendObject(one);
}

function sendEmpty(x: {}) {
  return track(x);
}

export function EmptyToPackage() {
  const one = startQuery().todo({ id: '1' });
  return one && sendEmpty(one);
}

function sendFirst(x: readonly [unknown, number]) {
  return track(x[0]);
}

export function TupleToPackage() {
  const one = startQuery().todo({ id: '1' });
  return one && sendFirst([one, 1]);
}

function sendRows(holder: { rows: readonly unknown[] | null }) {
  return plot(holder.rows ?? []);
}

export function MemberToPackage() {
  return sendRows({ rows: startQuery().todos({ limit: 5 }) });
}

function Chart(props: { rows: readonly unknown[] }) {
  return <BarChart data={props.rows}><Bar dataKey="text" /></BarChart>;
}

export function ComponentToPackage() {
  return <Chart rows={startQuery().todos({ limit: 5 })} />;
}

function Outer(props: { rows: readonly unknown[] }) {
  return <Chart rows={props.rows} />;
}

export function HandedOnToPackage() {
  return <Outer rows={startQuery().todos({ limit: 5 })} />;
}

// React's own type of the chart's props types its rows unknown.
function Typed(props: ComponentProps<typeof BarChart>) {
  return <BarChart data={props.data}><Bar dataKey="text" /></BarChart>;
}

export function ChartProps() {
  return <Typed data={startQuery().todos({ limit: 5 })} />;
}

function Spread(props: ComponentProps<typeof BarChart>) {
  return <BarChart {...props} />;
}

export function ChartPropsSpread() {
  return <Spread data={startQuery().todos({ limit: 5 })}><Bar dataKey="text" /></Spread>;
}

function Rest({ data, ...rest }: ComponentProps<typeof BarChart>) {
  return <BarChart data={data} {...rest} />;
}

export function ChartPropsRest() {
  return <Rest data={startQuery().todos({ limit: 5 })}><Bar dataKey="text" /></Rest>;
}

export function CastAtCall() {
  return <BarChart data={startQuery().todos({ limit: 5 }) as readonly unknown[]}><Bar dataKey="text" /></BarChart>;
}

function json(x: unknown) {
  return JSON.stringify(x);
}

export function Serialized() {
  const one = startQuery().todo({ id: '1' });
  return one && json(one);
}

function keys(x: unknown) {
  return Object.keys(x as object).join();
}

export function Keys() {
  const one = startQuery().todo({ id: '1' });
  return one && keys(one);
}

function values(x: object) {
  return Object.values(x).length;
}

export function Values() {
  const one = startQuery().todo({ id: '1' });
  return one && values(one);
}

function entries(x: unknown) {
  return Object.entries(x as object).length;
}

export function Entries() {
  const one = startQuery().todo({ id: '1' });
  return one && entries(one);
}

function names(x: unknown) {
  const out: string[] = [];
  if (typeof x === 'object' && x) for (const key in x) out.push(key);
  return out;
}

export function ForIn() {
  const one = startQuery().todo({ id: '1' });
  return one && names(one);
}

export function SerializedInline() {
  return startQuery().todos({ limit: 5 }).map((row: unknown) => JSON.stringify(row));
}

// A type predicate to a schema type tells the checker what it is and fetches nothing: TACTIQL1215 where it narrows (what is
// read after it is selected too).
function isTodo(x: unknown): x is Todo {
  return typeof x === 'object' && x !== null && 'id' in x;
}

function predicate(x: unknown) {
  return isTodo(x) ? x.text : '';
}

export function PredicateOfSchemaType() {
  const one = startQuery().todo({ id: '1' });
  return one && predicate(one);
}

// Beside a key nothing ties to its fields, where the package is generic: what the key names is not fetched.
export function GenericWithKey() {
  return sortRows(startQuery().todos({ limit: 5 }) as readonly unknown[], 'text').length;
}
