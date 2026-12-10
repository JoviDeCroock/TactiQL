import { startQuery } from '../graphql';
import { XPrepared, XProtoAssign, XProtoDefine, XProtoDefines, XUpgraded } from './xprotoDefs';
import {
  xSetProto, xReflectProto, xDunder, xDefine, xDefines, xAssign, xReexported, xNamespaced, xUnimported,
} from './xprotoInstances';
import { xUpgradedElsewhere } from './xprotoInstances';
import { prepare, upgrade } from './xprotoUpgrade';
import './xprotoWriters';

// Each calls a method of an instance another module changes: what runs reads done or the author's name, not text.
// (xUnimported's writer is loaded by the entry, xprotoEntry.ts, not here.)
export function SetProto() {
  return xSetProto.render(startQuery().todos({ limit: 1 })[0]!);
}
export function ReflectProto() {
  return xReflectProto.render(startQuery().todos({ limit: 2 })[0]!);
}
export function Dunder() {
  return xDunder.render(startQuery().todos({ limit: 3 })[0]!);
}
export function Define() {
  return xDefine.render(startQuery().todos({ limit: 4 })[0]!);
}
export function Defines() {
  return xDefines.render(startQuery().todos({ limit: 5 })[0]!);
}
export function Assign() {
  return xAssign.render(startQuery().todos({ limit: 6 })[0]!);
}
export function Reexported() {
  return xReexported.render(startQuery().todos({ limit: 7 })[0]!);
}
export function Namespaced() {
  return xNamespaced.render(startQuery().todos({ limit: 8 })[0]!);
}
export function Unimported() {
  return xUnimported.render(startQuery().todos({ limit: 9 })[0]!);
}
// Shape b: a function of another module replaces the prototype of what it is given.
export function Upgraded() {
  const r = new XUpgraded();
  upgrade(r);
  return r.render(startQuery().todos({ limit: 10 })[0]!);
}
export function Prepared() {
  const r = new XPrepared();
  prepare(r);
  return r.render(startQuery().todos({ limit: 11 })[0]!);
}
// A method written onto a class's prototype by another module.
export function ProtoDefine() {
  return new XProtoDefine().render(startQuery().todos({ limit: 12 })[0]!);
}
export function ProtoDefines() {
  return new XProtoDefines().render(startQuery().todos({ limit: 13 })[0]!);
}
export function ProtoAssign() {
  return new XProtoAssign().render(startQuery().todos({ limit: 14 })[0]!);
}
// Shape b, the function called by another module on an instance a third module exports.
export function UpgradedElsewhere() {
  return xUpgradedElsewhere.render(startQuery().todos({ limit: 15 })[0]!);
}
