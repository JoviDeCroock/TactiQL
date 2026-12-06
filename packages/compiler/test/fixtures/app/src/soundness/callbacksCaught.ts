import { startQuery } from '../graphql';

// Compiles; the development check catches it. A write made by code a project function
// runs with the object, rather than by the function itself: a callback it is given (in
// a property, returned by a helper, by name, passed on), a setter writing through what a
// constructor stored, a parameter's default naming an earlier parameter, `arguments`.
// Each changes `p.n` (or the first element's `n`) before the read; the check throws there.

type Box = { n: number };

function visit(o: Box, cb: (v: Box) => void) {
  cb(o);
}
function visitHeld(o: Box, options: { cb: (v: Box) => void }) {
  options.cb(o);
}
function visitBracket(o: Box, options: { cb: (v: Box) => void }) {
  options['cb'](o);
}
function visitDestructured(o: Box, { cb }: { cb: (v: Box) => void }) {
  cb(o);
}
function visitFn(o: Box, props: { fn: (o: Box) => void }) {
  props.fn(o);
}
function makeBump() {
  return (v: Box) => v.n++;
}
function make() {
  return { fn: (o: Box) => o.n++ };
}
function each<T>(list: T[], fn: (item: T) => void) {
  for (const item of list) fn(item);
}
function eachOf<T>(list: T[], fn: (item: T) => void) {
  list.forEach(fn);
}
function bumpOne(o: Box) {
  o.n++;
}
function bumpArguments(_o: Box) {
  (arguments[0] as Box).n++;
}
class SetterBox {
  box: Box;
  constructor(box: Box) {
    this.box = box;
  }
  set value(n: number) {
    this.box.n = n;
  }
}
class Defaulted {
  constructor(p: Box, before: Box = p) {
    before.n++;
  }
}
function bumpDefault(p: Box, alias: Box = p) {
  alias.n++;
}

export function CallbackDirect(p: Box) { const q = startQuery(); visit(p, (v) => v.n++); return q.todos({ limit: p.n }).length; }

export function CallbackProperty(p: Box) { const q = startQuery(); visitHeld(p, { cb: (v) => v.n++ }); return q.todos({ limit: p.n }).length; }

export function CallbackBracket(p: Box) { const q = startQuery(); visitBracket(p, { cb: (v) => v.n++ }); return q.todos({ limit: p.n }).length; }

export function CallbackDestructured(p: Box) { const q = startQuery(); visitDestructured(p, { cb: (v) => v.n++ }); return q.todos({ limit: p.n }).length; }

export function CallbackMethod(p: Box) { const q = startQuery(); visitHeld(p, { cb(v) { v.n++; } }); return q.todos({ limit: p.n }).length; }

export function CallbackConst(p: Box) { const options = { cb: (v: Box) => void v.n++ }; const q = startQuery(); visitHeld(p, options); return q.todos({ limit: p.n }).length; }

export function CallbackReturned(p: Box) { const q = startQuery(); visit(p, makeBump()); return q.todos({ limit: p.n }).length; }

export function ReproducerCallbackInObject(p: { n: number }) {
  const q = startQuery();
  visitHeld(p, { cb: (v) => v.n++ });
  return q.todos({ limit: p.n }).length;
}

export function ReproducerCallbackReturned(p: { n: number }) {
  const q = startQuery();
  visit(p, makeBump());
  return q.todos({ limit: p.n }).length;
}

export function Setter(p: Box) {
  const wrapper = new SetterBox(p);
  const q = startQuery();
  wrapper.value = 2;
  return q.todos({ limit: p.n }).length;
}

export function ConstructorDefault(p: Box) {
  const q = startQuery();
  new Defaulted(p);
  return q.todos({ limit: p.n }).length;
}

export function FunctionDefault(p: Box) {
  const q = startQuery();
  bumpDefault(p);
  return q.todos({ limit: p.n }).length;
}

export function ReturnedCallback(p: Box) {
  const q = startQuery();
  visitFn(p, make());
  return q.todos({ limit: p.n }).length;
}

export function ProjectEach(items: { n: number }[]) {
  const q = startQuery();
  each(items, (item) => item.n++);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

export function PassedOn(items: { n: number }[]) {
  const q = startQuery();
  eachOf(items, bumpOne);
  return q.todos({ limit: items[0]!.n })[0]?.text;
}

export function Arguments(p: { n: number }) {
  const q = startQuery();
  bumpArguments(p);
  return q.todos({ limit: p.n })[0]?.text;
}
