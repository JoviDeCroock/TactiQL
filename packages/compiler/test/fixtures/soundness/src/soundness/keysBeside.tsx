import { Finder, unparseFields } from 'rows-out';
import { startQuery } from '../graphql';

// The fields a list of strings names beside the rows, in a member typed as a list of names: each that is a field, and a
// string that is none (a column of its own) left alone. Was: nothing selected.
export function Columns() {
  const todos = startQuery().todos();
  return <a href={unparseFields({ fields: ['text', 'done', 'Total'], data: todos })}>csv</a>;
}
// Keys as objects (`{ name, weight }`), and a path written as a list (`['author', 'name']`). Was: nothing selected.
export function Weighted({ q }: { q: string }) {
  const todos = startQuery().todos();
  return <p>{new Finder(todos, { keys: [{ name: 'text', weight: 2 }, { name: ['author', 'name'], weight: 1 }] }).search(q).length}</p>;
}
