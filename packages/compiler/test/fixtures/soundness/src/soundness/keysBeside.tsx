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
