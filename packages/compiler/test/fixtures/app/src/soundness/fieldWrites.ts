import { startQuery } from '../graphql';

// Writes of a name the read depends on, after the query starts, on objects that are
// clearly others: made after the query starts (a literal, a copy a built-in makes, what
// `.with()` puts at the index it replaces, a deep copy), or made earlier and handed to
// no other code. Each sends the value the source reads, and returns it with what was written.

type Box = { n: number };

// The review's false rejections: replacing a slot of a copied list, and the new member of `.with()`.
export function AliasAssignedCopy(p: Box[]) {
  const q = startQuery();
  let copy = [{ n: 7 }];
  copy = p.filter(() => true);
  copy[0] = { n: 2 };
  return [q.todos({ limit: p[0]!.n }).length, copy[0]!.n];
}

export function AliasWithNew(p: Box[]) {
  const q = startQuery();
  const changed = p.with(0, { n: 7 });
  changed[0]!.n++;
  return [q.todos({ limit: p[0]!.n }).length, changed[0]!.n];
}

export function AliasWithReplacement(p: Box[]) {
  const q = startQuery();
  const replacement = { n: 1 };
  p.with(1, replacement)[1]!.n++;
  return [q.todos({ limit: p[0]!.n }).length, replacement.n];
}

// Deep copies: nothing in them is the argument's.
export function Cloned(p: Box[]) {
  const q = startQuery();
  const clone = structuredClone(p);
  clone[0]!.n++;
  return [q.todos({ limit: p[0]!.n }).length, clone[0]!.n];
}

export function JsonRoundTrip(p: Box) {
  const q = startQuery();
  const copy = JSON.parse(JSON.stringify(p)) as Box;
  copy.n++;
  return [q.todos({ limit: p.n }).length, copy.n];
}

// A copy's own property, and a literal holding new objects.
export function SpreadCopy(p: Box) {
  const q = startQuery();
  const copy = { ...p };
  copy.n = 3;
  return [q.todos({ limit: p.n }).length, copy.n];
}

export function NewMembers(p: Box) {
  const q = startQuery();
  const pair = { a: { n: 0 }, b: [{ n: 0 }] };
  pair.a.n = 3;
  pair.b[0]!.n = 4;
  return [q.todos({ limit: p.n }).length, pair.a.n + pair.b[0]!.n];
}

// Made before the query starts, but handed to no other code.
export function KeptLocal(p: Box) {
  const local = { n: 0 };
  const q = startQuery();
  local.n = 5;
  return [q.todos({ limit: p.n }).length, local.n];
}

// A copy a callback makes for each element.
export function MappedCopies(p: Box[]) {
  const q = startQuery();
  const copies = p.map((box) => ({ ...box }));
  copies[0]!.n = 6;
  return [q.todos({ limit: p[0]!.n }).length, copies[0]!.n];
}
