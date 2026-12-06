import { startQuery } from '../graphql';

// Each of these changes the argument between the query start and the read, through
// code the compiler can see: every read is an error.

type Box = { n: number };

// A setter writes through what the constructor stored.
class SetterBox {
  box: Box;
  constructor(box: Box) {
    this.box = box;
  }
  set value(n: number) {
    this.box.n = n;
  }
}

export function Setter(p: Box) {
  const wrapper = new SetterBox(p);
  const q = startQuery();
  wrapper.value = 2;
  return q.todos({ limit: p.n }).length;
}

// A parameter's default names an earlier parameter.
class Defaulted {
  constructor(p: Box, before: Box = p) {
    before.n++;
  }
}

export function ConstructorDefault(p: Box) {
  const q = startQuery();
  new Defaulted(p);
  return q.todos({ limit: p.n }).length;
}

function bumpDefault(p: Box, alias: Box = p) {
  alias.n++;
}

export function FunctionDefault(p: Box) {
  const q = startQuery();
  bumpDefault(p);
  return q.todos({ limit: p.n }).length;
}

// A callback held in the object a helper returns.
function visit(o: Box, props: { fn: (o: Box) => void }) {
  props.fn(o);
}

function make() {
  return { fn: (o: Box) => o.n++ };
}

export function ReturnedCallback(p: Box) {
  const q = startQuery();
  visit(p, make());
  return q.todos({ limit: p.n }).length;
}
