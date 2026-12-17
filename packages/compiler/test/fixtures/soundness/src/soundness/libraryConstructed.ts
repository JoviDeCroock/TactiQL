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

// Under another name in the function (`const B = Box`), or taken out of the module loaded when it runs (`const { Finder }
// = await import(...)`): the package's class, followed. One of several (`flag ? Box : Mine`, Mine the project's): said.
export function LocalName() {
  const B = Kept;
  const box = new B(startQuery().todos({ limit: 2 }));
  box.add(startQuery().todos({ limit: 6 })[0]!);
  return box.first().done;
}
export async function Loaded(query: string) {
  const { Finder: Late } = await import('box-package');
  const finder = new Late(startQuery().todos({ limit: 2 }));
  finder.add(startQuery().todos({ limit: 7 })[0]!);
  return finder.search(query).map((result) => result.item.text);
}
class Mine<T> extends Kept<T> {
  first(): T {
    return super.first();
  }
}
export function EitherClass(flag: boolean) {
  const B = flag ? Kept : Mine;
  const box = new B(startQuery().todos({ limit: 2 }));
  return box.first().done;
}
export function AnnotatedClass() {
  const B: typeof Kept = Mine;
  const box = new B(startQuery().todos({ limit: 2 }));
  return box.first().done;
}
