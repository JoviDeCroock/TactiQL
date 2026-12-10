import { XAuthor, XPrepared, XUpgraded, XUpgradedElsewhere } from './xprotoDefs';

// Functions of another module given an instance whose prototype they replace (shape b).
export function upgrade(r: XUpgraded) {
  Object.setPrototypeOf(r, XAuthor.prototype);
}
function upgradeAgain(r: XPrepared) {
  Object.setPrototypeOf(r, XAuthor.prototype);
}
// One that hands it on: the reader calls only this one.
export function prepare(r: XPrepared) {
  upgradeAgain(r);
}
// Called by another module (xprotoWriters.ts) on an instance a third module exports.
export function upgradeElsewhere(r: XUpgradedElsewhere) {
  Object.setPrototypeOf(r, XAuthor.prototype);
}
