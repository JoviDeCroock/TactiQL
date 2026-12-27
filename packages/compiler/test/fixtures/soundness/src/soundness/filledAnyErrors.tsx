import { startQuery } from '../graphql';

// A list, a map and a merge of the language that are typed any only by what they are made with: each keeps the data for
// code that reads it untyped. (Was: each type-checked, selected only `id`, and said nothing.)
type FaeKnown = { id: string };
function faeText(rows: any[]) { return rows[0].text as string; }
function faePushed(todo: FaeKnown) { const rows: any[] = []; rows.push(todo); return faeText(rows); }
function faeMapped(todo: FaeKnown) { const kept = new Map<string, any>([['a', todo]]); return kept.get('a').text as string; }
function faeMerged(todo: FaeKnown) { const merged = Object.assign({} as any, todo); return merged.text as string; }

export function FaePushed() { return <p>{faePushed(startQuery().todo({ id: '1' })!)}</p>; }
export function FaeMapped() { return <p>{faeMapped(startQuery().todo({ id: '1' })!)}</p>; }
export function FaeMerged() { return <p>{faeMerged(startQuery().todo({ id: '1' })!)}</p>; }

// A place its own declaration types any (`console.log(...data: any[])`) is no such list: nothing more is read of it here.
function faeLogged(todo: FaeKnown) { console.log(todo); return todo.id; }
export function FaeLogged() { return <p>{faeLogged(startQuery().todo({ id: '1' })!)}</p>; }
