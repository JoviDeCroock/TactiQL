import { startQuery } from '../graphql';
import { qaMapFns, qaMapList } from './qa8MapDefs';

// Each calls every function the Map or list holds, reached by iterating it: both reads are fetched.
export function ValuesFrom() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return Array.from(qaMapFns.values()).map((fn) => fn(todo));
}
export function SpreadMap() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return [...qaMapFns].map(([, fn]) => fn(todo));
}
export function FromMap() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  return Array.from(qaMapFns).map(([, fn]) => fn(todo));
}
export function SpreadValues() {
  const todo = startQuery().todos({ limit: 4 })[0]!;
  return [...qaMapFns.values()].map((fn) => fn(todo));
}
export function SpreadEntries() {
  const todo = startQuery().todos({ limit: 5 })[0]!;
  return [...qaMapFns.entries()].map(([, fn]) => fn(todo));
}
export function SpreadKeys() {
  const todo = startQuery().todos({ limit: 6 })[0]!;
  return [...qaMapFns.keys()].map((key) => qaMapFns.get(key)!(todo));
}
export function ForOf() {
  const todo = startQuery().todos({ limit: 7 })[0]!;
  const out: string[] = [];
  for (const [, fn] of qaMapFns) out.push(fn(todo));
  return out;
}
export function ForOfValues() {
  const todo = startQuery().todos({ limit: 8 })[0]!;
  const out: string[] = [];
  for (const fn of qaMapFns.values()) out.push(fn(todo));
  return out;
}
export function ForOfEntries() {
  const todo = startQuery().todos({ limit: 9 })[0]!;
  const out: string[] = [];
  for (const [, fn] of qaMapFns.entries()) out.push(fn(todo));
  return out;
}
export function ListValues() {
  const todo = startQuery().todos({ limit: 10 })[0]!;
  const out: string[] = [];
  for (const fn of qaMapList.values()) out.push(fn(todo));
  return out;
}
export function ListEntries() {
  const todo = startQuery().todos({ limit: 11 })[0]!;
  const out: string[] = [];
  for (const [, fn] of qaMapList.entries()) out.push(fn(todo));
  return out;
}
