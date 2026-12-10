import { XSetProto, XReflectProto, XDunder, XDefine, XDefines, XAssign, XReexported, XNamespaced, XUnimported, XUpgradedElsewhere } from './xprotoDefs';

// Instances other modules change (xprotoWriters.ts, xprotoUnimportedWriter.ts) and xprotoReaders.ts reads: one per shape.
export const xSetProto = new XSetProto();
export const xReflectProto = new XReflectProto();
export const xDunder = new XDunder();
export const xDefine = new XDefine();
export const xDefines = new XDefines();
export const xAssign = new XAssign();
export const xReexported = new XReexported();
export const xNamespaced = new XNamespaced();
export const xUnimported = new XUnimported();
export const xUpgradedElsewhere = new XUpgradedElsewhere();
