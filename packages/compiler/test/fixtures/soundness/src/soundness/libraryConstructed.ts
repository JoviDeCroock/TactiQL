import { Box as Kept, Finder } from 'box-package';
import { startQuery } from '../graphql';

// A package's class imported by name, made of rows (`new Fuse(rows)`): what is read of what it gives back selects on
// the rows, and on each query whose rows are put in after.

export function Searched(query: string) {
  const finder = new Finder(startQuery().todos({ limit: 2 }));
  return finder.search(query).map((result) => result.item.text);
}
export function AddedThenSearched(query: string) {
  const finder = new Finder(startQuery().todos({ limit: 2 }));
  finder.add(startQuery().todos({ limit: 5 })[0]!);
  return finder.search(query).map((result) => result.item.text);
}
export function Renamed() {
  const box = new Kept(startQuery().todos({ limit: 2 }));
  return box.first().done;
}
