import { startQuery } from '../graphql';
import { ProtoBase, ProtoCard, ProtoDerived, ProtoShared, protoObject, protoAuthor } from './prototypeDefs';
import './prototypePatch';

// A method call on a value whose prototype is set, or whose method is replaced, after it is made:
// each runs what was put there, and selects what that reads.

export function SetPrototype() {
  const r = new ProtoBase();
  Object.setPrototypeOf(r, ProtoDerived.prototype);
  return r.render(startQuery().todos({ limit: 1 })[0]!);
}

export function ReflectSetPrototype() {
  const r = new ProtoBase();
  Reflect.setPrototypeOf(r, ProtoDerived.prototype);
  return r.render(startQuery().todos({ limit: 2 })[0]!);
}

export function ProtoProperty() {
  const r = new ProtoBase();
  (r as unknown as { __proto__: object }).__proto__ = ProtoDerived.prototype;
  return r.render(startQuery().todos({ limit: 3 })[0]!);
}

export function PrototypeObject() {
  const r = new ProtoBase();
  Object.setPrototypeOf(r, protoObject);
  return r.render(startQuery().todos({ limit: 4 })[0]!);
}

export function Created() {
  const r: ProtoBase = Object.create(ProtoDerived.prototype);
  return r.render(startQuery().todos({ limit: 5 })[0]!);
}

export function DefineProperty() {
  const r = new ProtoBase();
  Object.defineProperty(r, 'render', { value: protoAuthor });
  return r.render(startQuery().todos({ limit: 6 })[0]!);
}

export function DefineProperties() {
  const r = new ProtoBase();
  Object.defineProperties(r, { render: { value: protoAuthor } });
  return r.render(startQuery().todos({ limit: 7 })[0]!);
}

export function Assigned() {
  const r = new ProtoBase();
  Object.assign(r, { render: protoAuthor });
  return r.render(startQuery().todos({ limit: 8 })[0]!);
}

export function PrototypeHere() {
  ProtoCard.prototype.render = protoAuthor;
  return new ProtoCard().render(startQuery().todos({ limit: 9 })[0]!);
}

export function PrototypeElsewhere() {
  return new ProtoShared().render(startQuery().todos({ limit: 10 })[0]!);
}

export function Instance() {
  const r = new ProtoBase();
  r.render = protoAuthor;
  return r.render(startQuery().todos({ limit: 11 })[0]!);
}

export function Alias() {
  const r = new ProtoBase();
  const s = r;
  s.render = protoAuthor;
  return r.render(startQuery().todos({ limit: 12 })[0]!);
}
