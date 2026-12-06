import { startQuery } from '../graphql';
import { bumpLimits, defaults, limits } from './counter';

// Writes the compiler follows into code that does not take the object as a parameter.
// Each makes the value read differ from the one the query starts with.

// Through `this`: in a method, and by a method called on the object.
export class Counter {
  n = 1;
  read() {
    const q = startQuery();
    this.n++;
    return q.todos({ limit: this.n })[0]?.text;
  }
  bump() {
    this.n++;
  }
  bumpTwice() {
    this.bump();
  }
}

export function MethodCall(p: Counter) {
  const q = startQuery();
  p.bump();
  return q.todos({ limit: p.n })[0]?.text;
}

export function MethodOfMethod(p: Counter) {
  const q = startQuery();
  p.bumpTwice();
  return q.todos({ limit: p.n })[0]?.text;
}

// Through a callback's parameter: an element is part of its list.
export function ForEach(items: { n: number }[]) {
  const q = startQuery();
  items.forEach((item) => item.n++);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

export function Mapped(items: { n: number }[]) {
  const q = startQuery();
  items.map((item) => item.n++);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

export function ForOf(items: { n: number }[]) {
  const q = startQuery();
  for (const item of items) item.n++;
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

export function ForIn(o: Record<string, number>) {
  const q = startQuery();
  for (const k in o) o[k]!++;
  return q.todos({ limit: o.a })[0]?.text;
}

function each<T>(list: T[], fn: (item: T) => void) {
  for (const item of list) fn(item);
}

export function ProjectEach(items: { n: number }[]) {
  const q = startQuery();
  each(items, (item) => item.n++);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

function bumpOne(o: { n: number }) {
  o.n++;
}

export function ByReference(items: { n: number }[]) {
  const q = startQuery();
  items.forEach(bumpOne);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

function eachOf<T>(list: T[], fn: (item: T) => void) {
  list.forEach(fn);
}

export function PassedOn(items: { n: number }[]) {
  const q = startQuery();
  eachOf(items, bumpOne);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

// Bindings a function reaches other than through its parameters.
function bumpLocalDefaults() {
  defaults.n++;
}

export function ModuleObject() {
  const q = startQuery();
  bumpLocalDefaults();
  return q.todos({ limit: defaults.n })[0]?.text;
}

export function OtherModule() {
  const q = startQuery();
  bumpLimits();
  return q.todos({ limit: limits.n })[0]?.text;
}

export function Closure(p: { n: number }) {
  const inc = () => {
    p.n++;
  };
  const q = startQuery();
  inc();
  return q.todos({ limit: p.n })[0]?.text;
}

// Rest parameters and `arguments`.
function bumpRest(...xs: { n: number }[]) {
  xs[0]!.n++;
}

export function Rest(p: { n: number }) {
  const q = startQuery();
  bumpRest(p);
  return q.todos({ limit: p.n })[0]?.text;
}

function bumpAll(...xs: { n: number }[]) {
  for (const x of xs) x.n++;
}

export function RestLoop(p: { n: number }) {
  const q = startQuery();
  bumpAll({ n: 0 }, p);
  return q.todos({ limit: p.n })[0]?.text;
}

function bumpArguments(_o: { n: number }) {
  (arguments[0] as { n: number }).n++;
}

export function Arguments(p: { n: number }) {
  const q = startQuery();
  bumpArguments(p);
  return q.todos({ limit: p.n })[0]?.text;
}

export function Spread(ps: { n: number }[]) {
  const q = startQuery();
  bumpRest(...ps);
  return q.todos({ limit: ps[0]!.n })[0]?.text;
}
