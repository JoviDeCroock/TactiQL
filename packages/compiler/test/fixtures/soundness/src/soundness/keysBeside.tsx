import { Finder, unparseFields } from 'rows-out';
import { startQuery } from '../graphql';

// The fields a list of strings names beside the rows, in a member typed as a list of names. Was: nothing selected. (A string
// there that names no field is TACTIQL1352: see libraryKeyLists.ts.)
export function Columns() {
  const todos = startQuery().todos();
  return <a href={unparseFields({ fields: ['text', 'done'], data: todos })}>csv</a>;
}
// Keys as objects (`{ name, weight }`), and a path written as a list (`['author', 'name']`). Was: nothing selected.
export function Weighted({ q }: { q: string }) {
  const todos = startQuery().todos();
  return <p>{new Finder(todos, { keys: [{ name: 'text', weight: 2 }, { name: ['author', 'name'], weight: 1 }] }).search(q).length}</p>;
}
// Said once: a key object's name known only when the program runs, as one name or as a step of a path.
export function NamedLater({ q, field }: { q: string; field: string }) {
  const todos = startQuery().todos();
  return <p>{new Finder(todos, { keys: [{ name: field, weight: 2 }] }).search(q).length}</p>;
}
export function PathLater({ q, field }: { q: string; field: string }) {
  const todos = startQuery().todos();
  return <p>{new Finder(todos, { keys: [{ name: ['author', field], weight: 2 }] }).search(q).length}</p>;
}
