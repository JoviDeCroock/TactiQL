import { startQuery } from '../graphql';
import { lhCacheAny, lhCacheObject, lhCacheRecord, lhCacheTyped, lhCacheUnknown, LhCtxObject, LhCtxUnknown, lhHolder, lhIds, lhListObject, lhListUnknown, lhMarked, lhSeen, lhSinkObject, lhSinkUnknown, lhWeak } from './looseHolders';

// Data put where nothing says what is read of it (any, unknown, object, a Map or Set of them): said, as for unknown.
export function LhMapAny() { const t = startQuery().todo({ id: '1' }); if (t) lhCacheAny.set(t.id, t); return null; }
export function LhMapUnknown() { const t = startQuery().todo({ id: '2' }); if (t) lhCacheUnknown.set(t.id, t); return null; }
export function LhMapObject() { const t = startQuery().todo({ id: '3' }); if (t) lhCacheObject.set(t.id, t); return null; }
export function LhMapRecord() { const t = startQuery().todo({ id: '4' }); if (t) lhCacheRecord.set(t.id, t); return null; }
export function LhMapTyped() { const t = startQuery().todo({ id: '5' }); if (t) lhCacheTyped.set(t.id, t); return null; }
export function LhSetUnknown() { const t = startQuery().todo({ id: '6' }); if (t) lhSeen.add(t); return null; }
export function LhWeakValue() { const t = startQuery().todo({ id: '7' }); if (t) lhWeak.set(t, t); return null; }
export function LhPushUnknown() { const t = startQuery().todo({ id: '8' }); if (t) lhListUnknown.push(t); return null; }
export function LhUnshiftObject() { const t = startQuery().todo({ id: '9' }); if (t) lhListObject.unshift(t); return null; }
export function LhSpliceObject() { const t = startQuery().todo({ id: '10' }); if (t) lhListObject.splice(0, 0, t); return null; }
export function LhNewMap() { const t = startQuery().todo({ id: '11' }); if (t) lhHolder.map = new Map([[t.id, t]]); return null; }
export function LhNewMapUnknown() { const t = startQuery().todo({ id: '12' }); if (t) lhHolder.map = new Map<string, unknown>([[t.id, t]]); return null; }
export function LhCtxUnknownValue() { const t = startQuery().todo({ id: '13' }); return <LhCtxUnknown.Provider value={t}><b /></LhCtxUnknown.Provider>; }
export function LhCtxObjectValue() { const t = startQuery().todo({ id: '14' }); return <LhCtxObject value={t}><b /></LhCtxObject>; }
export function LhMemberObject() { const t = startQuery().todo({ id: '15' }); lhHolder.todo = t; return null; }
export function LhMemberUnknown() { const t = startQuery().todo({ id: '16' }); lhHolder.loose = t; return null; }
export function LhParamObject() { const t = startQuery().todo({ id: '17' }); if (t) lhSinkObject.put(t); return null; }
export function LhParamUnknown() { const t = startQuery().todo({ id: '18' }); if (t) lhSinkUnknown.put(t); return null; }
export function LhGlobal() { const t = startQuery().todo({ id: '19' }); if (t) globalThis.lhCurrent = t; return null; }

// Quiet: compared (a WeakSet's or WeakMap's key, a function of the module that only compares), or a Map made and read here.
const lhLast: { value: object | null } = { value: null };
function lhSame(value: object) { return value === lhLast.value; }
export function LhMarkedKey() { const t = startQuery().todo({ id: '20' }); if (t && !lhMarked.has(t)) lhMarked.add(t); return t ? lhIds.get(t) ?? null : null; }
export function LhCompared() { const t = startQuery().todo({ id: '21' }); return t && lhSame(t) ? 'same' : null; }
export function LhLocalMap() {
  const t = startQuery().todo({ id: '22' });
  const local = new Map<string, unknown>();
  if (t) local.set(t.id, t);
  return local.size;
}
