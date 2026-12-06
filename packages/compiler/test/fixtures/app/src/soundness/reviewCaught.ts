import { startQuery } from '../graphql';
import { increment } from './checkHelpers';

// Compiles; the development check catches it. The programs of the review that sent a
// stale value without the check, and those its write rule caught only because a
// property of the same name was written: each changes `p.n` (or `items.length`)
// between the start of the query and the read in a way the compiler does not follow
// with certainty (a proxy, a reviver, a bound function, a tagged template, a method
// override, getters and setters reached through brackets, destructuring, `++` or
// `Object.assign`, a receiver of `Reflect.set`, extra properties of an open type,
// `push` bound or called through the prototype, a cached factory, a constructor that
// returns what it is given, an element of a copy, a prototype's member). With the
// check on, each throws at the read.

type Item = { n: number };

function bumpItem(value: Item) {
  value.n++;
}
let target: Item;
function setTarget(value: Item) {
  target = value;
}
function bumpTarget(_strings: TemplateStringsArray) {
  target.n++;
}
class Base {
  change(_value: Item) {}
}
class Derived extends Base {
  override change(value: Item) {
    value.n++;
  }
}
export function makeDerived(): Base {
  return new Derived();
}
class Ticker {
  input: Item;
  constructor(input: Item) {
    this.input = input;
  }
  get tick() {
    return ++this.input.n;
  }
}
class Setter {
  input: Item;
  constructor(input: Item) {
    this.input = input;
  }
  get tick() {
    return 1;
  }
  set tick(value: number) {
    this.input.n = value;
  }
}
let cache: Item;
function cached() {
  return cache;
}
class Returning {
  n = 0;
  constructor(existing: Returning) {
    return existing;
  }
}
class Inheriting extends Returning {}

export function Reviver(p: Item) {
  const q = startQuery();
  const decoded = JSON.parse('{"item":null}', (key, value) => (key === 'item' ? p : value)) as { item: Item };
  decoded.item.n++;
  return q.todos({ limit: p.n }).length;
}

export function Bind(p: Item) {
  const q = startQuery();
  const change = bumpItem.bind(null, p);
  change();
  return q.todos({ limit: p.n }).length;
}

export function CrossModuleBind(p: Item) {
  const q = startQuery();
  const change = increment.bind(null, p);
  change();
  return q.todos({ limit: p.n }).length;
}

export function TaggedTemplate(p: Item) {
  const q = startQuery();
  setTarget(p);
  bumpTarget`go`;
  return q.todos({ limit: p.n }).length;
}

export function VirtualMethod(p: { holder: Base; n: number }) {
  const q = startQuery();
  p.holder.change(p);
  return q.todos({ limit: p.n }).length;
}

export function BracketGetter(p: Item) {
  const counter = new Ticker(p);
  const q = startQuery();
  void counter['tick'];
  return q.todos({ limit: p.n }).length;
}

export function DotGetter(p: Item) {
  const counter = new Ticker(p);
  const q = startQuery();
  void counter.tick;
  return q.todos({ limit: p.n }).length;
}

export function DestructuringGetter(p: Item) {
  const counter = new Ticker(p);
  const q = startQuery();
  const { tick } = counter;
  void tick;
  return q.todos({ limit: p.n }).length;
}

export function CompoundSetter(p: Item) {
  const counter = new Setter(p);
  const q = startQuery();
  counter.tick++;
  return q.todos({ limit: p.n }).length;
}

export function AssignSetter(p: Item) {
  const counter = new Setter(p);
  const q = startQuery();
  Object.assign(counter, { tick: 2 });
  return q.todos({ limit: p.n }).length;
}

export function ProxyWrite(p: Item) {
  const q = startQuery();
  const alias = new Proxy(p, {});
  alias.n++;
  return q.todos({ limit: p.n }).length;
}

export function ReflectReceiver(p: Item) {
  const q = startQuery();
  Reflect.set({}, 'n', 2, p);
  return q.todos({ limit: p.n }).length;
}

export function AssignStructuralExtra(p: Item) {
  const wider = { other: true, n: 2 };
  const source: { other: boolean } = wider;
  const q = startQuery();
  Object.assign(p, source);
  return q.todos({ limit: p.n }).length;
}

export function DefinePropertiesStructuralExtra(p: Item) {
  const wider = { other: { value: true }, n: { value: 2 } };
  const descriptors: { other: PropertyDescriptor } = wider;
  const q = startQuery();
  Object.defineProperties(p, descriptors);
  return q.todos({ limit: p.n }).length;
}

export function BoundArrayMethod(items: number[]) {
  const q = startQuery();
  const push = items.push.bind(items);
  push(2);
  return q.todos({ limit: items.length }).length;
}

export function ArrayPrototypeCall(items: number[]) {
  const q = startQuery();
  Array.prototype.push.call(items, 2);
  return q.todos({ limit: items.length }).length;
}

export function CachedFactory(p: Item) {
  cache = p;
  const q = startQuery();
  const alias = cached();
  alias.n++;
  return q.todos({ limit: p.n }).length;
}

export function ConstructorExplicitReturn(p: Returning) {
  const q = startQuery();
  const alias = new Returning(p);
  alias.n++;
  return q.todos({ limit: p.n }).length;
}

export function ConstructorInheritedReturn(p: Returning) {
  const q = startQuery();
  const alias = new Inheriting(p);
  alias.n++;
  return q.todos({ limit: p.n }).length;
}

export function SharedFilterMember(p: Item) {
  const q = startQuery();
  const alias = [p].filter(() => true);
  alias[0]!.n++;
  return q.todos({ limit: p.n }).length;
}

export function SharedWithMember(p: Item) {
  const q = startQuery();
  const alias = [{ n: 0 }, p].with(0, { n: 3 });
  alias[1]!.n++;
  return q.todos({ limit: p.n }).length;
}

export function InheritedMember(p: Item) {
  const q = startQuery();
  const alias: { item: Item } = Object.create({ item: p });
  alias.item.n++;
  return q.todos({ limit: p.n }).length;
}
