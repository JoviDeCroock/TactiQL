import { startQuery } from '../graphql';

// Compiles; the development check catches it. A write made by code a project function
// runs with the object, rather than by the function itself: a setter writing through
// what a constructor stored, a parameter's default naming an earlier parameter,
// `arguments`. Each changes `p.n` before the read; the check throws there. (A callback
// the function is given and runs with the object is followed: callbacksRunErrors.ts.)

type Box = { n: number };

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

export function Arguments(p: { n: number }) {
  const q = startQuery();
  bumpArguments(p);
  return q.todos({ limit: p.n })[0]?.text;
}
