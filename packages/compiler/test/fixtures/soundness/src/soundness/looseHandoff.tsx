import { check } from 'any-chart';
import { startQuery } from '../graphql';

// Schema data handed to a function or component of the project at a place typed loosely (`unknown`, `object`, an
// object of any keys, below a member, in a tuple, with null beside it), with no cast at the call: the compiler follows
// it in the body, so what the body reads after narrowing it (`'text' in x`, `Array.isArray`, a cast inside) is
// selected, and what only prints it (`String(x)`, `console.log(x)`) needs nothing.

function label(x: unknown) {
  return typeof x === 'object' && x !== null && 'text' in x ? String(x.text) : '';
}

export function NarrowedByIn() {
  const one = startQuery().todo({ id: '1' });
  return one && label(one);
}

export function NarrowedByInMapped() {
  return startQuery().todos({ limit: 5 }).map(label).join();
}

export function NarrowedInline() {
  return startQuery().todos({ limit: 5 }).map((row: unknown) => (typeof row === 'object' && row !== null && 'text' in row ? String(row.text) : '')).join();
}

function first(x: unknown) {
  return Array.isArray(x) ? String(x[0].text) : '';
}

export function NarrowedByIsArray() {
  return first(startQuery().todos({ limit: 5 }));
}

export function CastInside() {
  const one = startQuery().todo({ id: '1' });
  return one && ((value: unknown) => (value as { text: string }).text)(one);
}

function outer(x: unknown) {
  return label(x);
}

export function HandedOn() {
  const one = startQuery().todo({ id: '1' });
  return one && outer(one);
}

function member(holder: { row: unknown }) {
  return label(holder.row);
}

export function BelowMember() {
  const one = startQuery().todo({ id: '1' });
  return one && member({ row: one });
}

function Label({ row }: { row: unknown }) {
  return <span>{typeof row === 'object' && row !== null && 'text' in row ? String(row.text) : ''}</span>;
}

export function Component() {
  const one = startQuery().todo({ id: '1' });
  return one && <Label row={one} />;
}

function plain(x: object | null) {
  return x && 'text' in x ? String(x.text) : '';
}

export function ObjectOrNull() {
  return plain(startQuery().todo({ id: '1' }));
}

function pair(x: readonly [unknown, number]) {
  return label(x[0]) + x[1];
}

export function InTuple() {
  const one = startQuery().todo({ id: '1' });
  return one && pair([one, 1]);
}

// A predicate of the app's own: what is read after it is followed.
function isText(x: unknown): x is { text: string } {
  return typeof x === 'object' && x !== null && 'text' in x;
}

function byPredicate(x: unknown) {
  return isText(x) ? x.text : '';
}

export function NarrowedByPredicate() {
  const one = startQuery().todo({ id: '1' });
  return one && byPredicate(one);
}

function show(x: unknown) {
  console.log(x);
  return String(x);
}

// Printed only: nothing more is needed of it (the text is read beside it).
export function Printed() {
  const one = startQuery().todo({ id: '1' });
  return one && [show(one), one.text];
}

function Count(props: { rows: readonly unknown[] }) {
  return <p>{props.rows.length}</p>;
}

// Counted only: nothing of a row is needed.
export function Counted() {
  return <Count rows={startQuery().todos({ limit: 5 })} />;
}

// A const annotated loosely, handed alone where a package is generic (a test's `expect(rows)`): taken as the data typed
// would be, nothing said (the text is read beside it).
export function CheckedAlone() {
  const one = startQuery().todo({ id: '1' });
  const seen: unknown[] = [one];
  return one && [check(seen).equals([]), one.text];
}
