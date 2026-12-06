import { startQuery } from '../graphql';

// Every way to reach p.o (or an element of list) through another name, times every way
// to change it after the query starts: each hoisted read is NOGQL1004. Table: <alias><write>.
type P = { o: { n: number } };
type N = { n: number };

function identity<T>(x: T) {
  return x;
}

function inner(x: P) {
  return x.o;
}

function setN(x: N) {
  x.n = 2;
}

function setHeld(x: { held: N }) {
  x.held.n = 2;
}

export function DirectAssign(p: P, list: N[]) {
  
  const q = startQuery();
  p.o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function DirectIncrement(p: P, list: N[]) {
  
  const q = startQuery();
  p.o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function DirectHelper(p: P, list: N[]) {
  
  const q = startQuery();
  setN(p.o);
  return q.todos({ limit: p.o.n }).length;
}

export function DirectObjectAssign(p: P, list: N[]) {
  
  const q = startQuery();
  Object.assign(p.o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function DirectWrapped(p: P, list: N[]) {
  
  const q = startQuery();
  setHeld({ held: p.o });
  return q.todos({ limit: p.o.n }).length;
}

export function DirectTupleSpread(p: P, list: N[]) {
  
  const q = startQuery();
  setN(...[p.o]);
  return q.todos({ limit: p.o.n }).length;
}

export function DestructuredAssign(p: P, list: N[]) {
  const { o } = p;
  const q = startQuery();
  o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function DestructuredIncrement(p: P, list: N[]) {
  const { o } = p;
  const q = startQuery();
  o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function DestructuredHelper(p: P, list: N[]) {
  const { o } = p;
  const q = startQuery();
  setN(o);
  return q.todos({ limit: p.o.n }).length;
}

export function DestructuredObjectAssign(p: P, list: N[]) {
  const { o } = p;
  const q = startQuery();
  Object.assign(o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function DestructuredWrapped(p: P, list: N[]) {
  const { o } = p;
  const q = startQuery();
  setHeld({ held: o });
  return q.todos({ limit: p.o.n }).length;
}

export function DestructuredTupleSpread(p: P, list: N[]) {
  const { o } = p;
  const q = startQuery();
  setN(...[o]);
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayDestructuredAssign(p: P, list: N[]) {
  const [first] = list;
  const q = startQuery();
  first.n = 2;
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArrayDestructuredIncrement(p: P, list: N[]) {
  const [first] = list;
  const q = startQuery();
  first.n++;
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArrayDestructuredHelper(p: P, list: N[]) {
  const [first] = list;
  const q = startQuery();
  setN(first);
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArrayDestructuredObjectAssign(p: P, list: N[]) {
  const [first] = list;
  const q = startQuery();
  Object.assign(first, { n: 2 });
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArrayDestructuredWrapped(p: P, list: N[]) {
  const [first] = list;
  const q = startQuery();
  setHeld({ held: first });
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArrayDestructuredTupleSpread(p: P, list: N[]) {
  const [first] = list;
  const q = startQuery();
  setN(...[first]);
  return q.todos({ limit: list[0]!.n }).length;
}

export function ObjectRestAssign(p: P, list: N[]) {
  const { ...rest } = p;
  const q = startQuery();
  rest.o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectRestIncrement(p: P, list: N[]) {
  const { ...rest } = p;
  const q = startQuery();
  rest.o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectRestHelper(p: P, list: N[]) {
  const { ...rest } = p;
  const q = startQuery();
  setN(rest.o);
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectRestObjectAssign(p: P, list: N[]) {
  const { ...rest } = p;
  const q = startQuery();
  Object.assign(rest.o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectRestWrapped(p: P, list: N[]) {
  const { ...rest } = p;
  const q = startQuery();
  setHeld({ held: rest.o });
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectRestTupleSpread(p: P, list: N[]) {
  const { ...rest } = p;
  const q = startQuery();
  setN(...[rest.o]);
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayRestAssign(p: P, list: N[]) {
  const [, ...rest] = list;
  const q = startQuery();
  rest[0]!.n = 2;
  return q.todos({ limit: list[1]!.n }).length;
}

export function ArrayRestIncrement(p: P, list: N[]) {
  const [, ...rest] = list;
  const q = startQuery();
  rest[0]!.n++;
  return q.todos({ limit: list[1]!.n }).length;
}

export function ArrayRestHelper(p: P, list: N[]) {
  const [, ...rest] = list;
  const q = startQuery();
  setN(rest[0]!);
  return q.todos({ limit: list[1]!.n }).length;
}

export function ArrayRestObjectAssign(p: P, list: N[]) {
  const [, ...rest] = list;
  const q = startQuery();
  Object.assign(rest[0]!, { n: 2 });
  return q.todos({ limit: list[1]!.n }).length;
}

export function ArrayRestWrapped(p: P, list: N[]) {
  const [, ...rest] = list;
  const q = startQuery();
  setHeld({ held: rest[0]! });
  return q.todos({ limit: list[1]!.n }).length;
}

export function ArrayRestTupleSpread(p: P, list: N[]) {
  const [, ...rest] = list;
  const q = startQuery();
  setN(...[rest[0]!]);
  return q.todos({ limit: list[1]!.n }).length;
}

export function SpreadCopyAssign(p: P, list: N[]) {
  const copy = { ...p };
  const q = startQuery();
  copy.o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function SpreadCopyIncrement(p: P, list: N[]) {
  const copy = { ...p };
  const q = startQuery();
  copy.o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function SpreadCopyHelper(p: P, list: N[]) {
  const copy = { ...p };
  const q = startQuery();
  setN(copy.o);
  return q.todos({ limit: p.o.n }).length;
}

export function SpreadCopyObjectAssign(p: P, list: N[]) {
  const copy = { ...p };
  const q = startQuery();
  Object.assign(copy.o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function SpreadCopyWrapped(p: P, list: N[]) {
  const copy = { ...p };
  const q = startQuery();
  setHeld({ held: copy.o });
  return q.todos({ limit: p.o.n }).length;
}

export function SpreadCopyTupleSpread(p: P, list: N[]) {
  const copy = { ...p };
  const q = startQuery();
  setN(...[copy.o]);
  return q.todos({ limit: p.o.n }).length;
}

export function ArraySpreadCopyAssign(p: P, list: N[]) {
  const copy = [...list];
  const q = startQuery();
  copy[0]!.n = 2;
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArraySpreadCopyIncrement(p: P, list: N[]) {
  const copy = [...list];
  const q = startQuery();
  copy[0]!.n++;
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArraySpreadCopyHelper(p: P, list: N[]) {
  const copy = [...list];
  const q = startQuery();
  setN(copy[0]!);
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArraySpreadCopyObjectAssign(p: P, list: N[]) {
  const copy = [...list];
  const q = startQuery();
  Object.assign(copy[0]!, { n: 2 });
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArraySpreadCopyWrapped(p: P, list: N[]) {
  const copy = [...list];
  const q = startQuery();
  setHeld({ held: copy[0]! });
  return q.todos({ limit: list[0]!.n }).length;
}

export function ArraySpreadCopyTupleSpread(p: P, list: N[]) {
  const copy = [...list];
  const q = startQuery();
  setN(...[copy[0]!]);
  return q.todos({ limit: list[0]!.n }).length;
}

export function ObjectWrapperAssign(p: P, list: N[]) {
  const w = { o: p.o };
  const q = startQuery();
  w.o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectWrapperIncrement(p: P, list: N[]) {
  const w = { o: p.o };
  const q = startQuery();
  w.o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectWrapperHelper(p: P, list: N[]) {
  const w = { o: p.o };
  const q = startQuery();
  setN(w.o);
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectWrapperObjectAssign(p: P, list: N[]) {
  const w = { o: p.o };
  const q = startQuery();
  Object.assign(w.o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectWrapperWrapped(p: P, list: N[]) {
  const w = { o: p.o };
  const q = startQuery();
  setHeld({ held: w.o });
  return q.todos({ limit: p.o.n }).length;
}

export function ObjectWrapperTupleSpread(p: P, list: N[]) {
  const w = { o: p.o };
  const q = startQuery();
  setN(...[w.o]);
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayWrapperAssign(p: P, list: N[]) {
  const w = [p.o];
  const q = startQuery();
  w[0]!.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayWrapperIncrement(p: P, list: N[]) {
  const w = [p.o];
  const q = startQuery();
  w[0]!.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayWrapperHelper(p: P, list: N[]) {
  const w = [p.o];
  const q = startQuery();
  setN(w[0]!);
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayWrapperObjectAssign(p: P, list: N[]) {
  const w = [p.o];
  const q = startQuery();
  Object.assign(w[0]!, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayWrapperWrapped(p: P, list: N[]) {
  const w = [p.o];
  const q = startQuery();
  setHeld({ held: w[0]! });
  return q.todos({ limit: p.o.n }).length;
}

export function ArrayWrapperTupleSpread(p: P, list: N[]) {
  const w = [p.o];
  const q = startQuery();
  setN(...[w[0]!]);
  return q.todos({ limit: p.o.n }).length;
}

export function AliasAssign(p: P, list: N[]) {
  const a = p;
  const q = startQuery();
  a.o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function AliasIncrement(p: P, list: N[]) {
  const a = p;
  const q = startQuery();
  a.o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function AliasHelper(p: P, list: N[]) {
  const a = p;
  const q = startQuery();
  setN(a.o);
  return q.todos({ limit: p.o.n }).length;
}

export function AliasObjectAssign(p: P, list: N[]) {
  const a = p;
  const q = startQuery();
  Object.assign(a.o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function AliasWrapped(p: P, list: N[]) {
  const a = p;
  const q = startQuery();
  setHeld({ held: a.o });
  return q.todos({ limit: p.o.n }).length;
}

export function AliasTupleSpread(p: P, list: N[]) {
  const a = p;
  const q = startQuery();
  setN(...[a.o]);
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedAssign(p: P, list: N[]) {
  const a = identity(p);
  const q = startQuery();
  a.o.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedIncrement(p: P, list: N[]) {
  const a = identity(p);
  const q = startQuery();
  a.o.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedHelper(p: P, list: N[]) {
  const a = identity(p);
  const q = startQuery();
  setN(a.o);
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedObjectAssign(p: P, list: N[]) {
  const a = identity(p);
  const q = startQuery();
  Object.assign(a.o, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedWrapped(p: P, list: N[]) {
  const a = identity(p);
  const q = startQuery();
  setHeld({ held: a.o });
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedTupleSpread(p: P, list: N[]) {
  const a = identity(p);
  const q = startQuery();
  setN(...[a.o]);
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedMemberAssign(p: P, list: N[]) {
  const a = inner(p);
  const q = startQuery();
  a.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedMemberIncrement(p: P, list: N[]) {
  const a = inner(p);
  const q = startQuery();
  a.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedMemberHelper(p: P, list: N[]) {
  const a = inner(p);
  const q = startQuery();
  setN(a);
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedMemberObjectAssign(p: P, list: N[]) {
  const a = inner(p);
  const q = startQuery();
  Object.assign(a, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedMemberWrapped(p: P, list: N[]) {
  const a = inner(p);
  const q = startQuery();
  setHeld({ held: a });
  return q.todos({ limit: p.o.n }).length;
}

export function ReturnedMemberTupleSpread(p: P, list: N[]) {
  const a = inner(p);
  const q = startQuery();
  setN(...[a]);
  return q.todos({ limit: p.o.n }).length;
}

export function LetAssign(p: P, list: N[]) {
  let a = p.o;
  const q = startQuery();
  a.n = 2;
  return q.todos({ limit: p.o.n }).length;
}

export function LetIncrement(p: P, list: N[]) {
  let a = p.o;
  const q = startQuery();
  a.n++;
  return q.todos({ limit: p.o.n }).length;
}

export function LetHelper(p: P, list: N[]) {
  let a = p.o;
  const q = startQuery();
  setN(a);
  return q.todos({ limit: p.o.n }).length;
}

export function LetObjectAssign(p: P, list: N[]) {
  let a = p.o;
  const q = startQuery();
  Object.assign(a, { n: 2 });
  return q.todos({ limit: p.o.n }).length;
}

export function LetWrapped(p: P, list: N[]) {
  let a = p.o;
  const q = startQuery();
  setHeld({ held: a });
  return q.todos({ limit: p.o.n }).length;
}

export function LetTupleSpread(p: P, list: N[]) {
  let a = p.o;
  const q = startQuery();
  setN(...[a]);
  return q.todos({ limit: p.o.n }).length;
}

// A let assigned a new object before the write, but not on every way to it: the write may
// still change p.
export function ReassignedConditionally(p: N, flag: boolean) {
  let alias = p;
  const q = startQuery();
  if (flag) alias = { n: 0 };
  alias.n = 2;
  return q.todos({ limit: p.n }).length;
}

export function ReassignedBack(p: N) {
  let alias: N = { n: 0 };
  const q = startQuery();
  alias = p;
  alias.n = 2;
  return q.todos({ limit: p.n }).length;
}

export function ReassignedInLoop(p: N) {
  let alias: N = { n: 0 };
  const q = startQuery();
  for (let i = 0; i < 2; i++) {
    alias.n = 2;
    alias = p;
  }
  return q.todos({ limit: p.n }).length;
}

export function ReassignedByClosure(p: N) {
  let alias = p;
  const reset = () => {
    alias = p;
  };
  const q = startQuery();
  alias = { n: 0 };
  reset();
  alias.n = 2;
  return q.todos({ limit: p.n }).length;
}
