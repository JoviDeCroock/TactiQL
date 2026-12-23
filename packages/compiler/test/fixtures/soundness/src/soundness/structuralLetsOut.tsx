import { startQuery, type Todo } from '../graphql';

// A parameter typed by plain values whose body lets the object out of that type: a cast, an `in` test, a read by any
// key, a binding typed any. Its type does not say what is read, so the body decides, as for a parameter typed
// `unknown`. (Was: each type-checked, selected only `id`, and said nothing.)
function sloAny(t: { id: string }) { return (t as any).text as string; }
function sloIn(t: { id: string }) { return 'text' in t ? String(t.text) : ''; }
function sloIndex(t: { id: string }, key: string) { return (t as Record<string, unknown>)[key] as string; }
function sloCast(t: { id: string }) { return (t as { id: string; text: string }).text; }
function sloHeld(t: { id: string }) { const held: any = t; return held.text as string; }
function SloProp({ t }: { t: { id: string } }) { const held: any = t; return <p>{held.text}</p>; }
function SloPropIn({ t }: { t: { id: string } }) { return <p>{'text' in t ? String(t.text) : ''}</p>; }

export function sloShowAny() { return sloAny(startQuery().todo({ id: '1' })!); }
export function sloShowIn() { return sloIn(startQuery().todo({ id: '1' })!); }
export function sloShowIndex() { return sloIndex(startQuery().todo({ id: '1' })!, 'text'); }
export function sloShowCast() { return sloCast(startQuery().todo({ id: '1' })!); }
export function sloShowHeld() { return sloHeld(startQuery().todo({ id: '1' })!); }
export function SloShowProp() { return <SloProp t={startQuery().todo({ id: '1' })!} />; }
export function SloShowPropIn() { return <SloPropIn t={startQuery().todo({ id: '1' })!} />; }
// Read as its type says: nothing more to select, nothing to say.
export function sloShowTyped() { return ((t: { id: string; text: string }) => t.text)(startQuery().todo({ id: '1' })!); }
export type SloUnused = Todo;
