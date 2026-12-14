import Keyed, { FieldIndex } from 'keyed-search';
import { startQuery, type Todo } from '../graphql';

// Rows put into a package's object it follows are read by the keys the call that made it names (`new Fuse(rows, { keys })`),
// as the rows it was made of are.
export function Added(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 1 }), { keys: ['text'] });
  index.add(startQuery().todos({ limit: 2 })[0]!);
  return index.search(query).map((result) => result.item.done);
}
export function Replaced(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 1 }), { keys: ['text'] });
  index.setCollection(startQuery().todos({ limit: 3 }));
  return index.search(query).map((result) => result.item.id);
}
export function MadeEmpty(query: string) {
  const index = new Keyed<Todo>([], { keys: ['text'] });
  index.add(startQuery().todos({ limit: 4 })[0]!);
  return index.search(query).map((result) => result.item.id);
}
export function Aliased(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 1 }), { keys: ['text'] });
  const same = index;
  same.add(startQuery().todos({ limit: 5 })[0]!);
  return index.search(query).map((result) => result.item.id);
}
// Not followed (a parameter): said where the rows are put in.
export function fillGiven(index: Keyed<Todo>) {
  index.add(startQuery().todos({ limit: 6 })[0]!);
}
// Made of options alone, the rows given later (`new MiniSearch<Todo>({ fields })`, then `addAll`, `add`): what its options
// name is read of each.
export function FieldsOfFilled(query: string) {
  const index = new FieldIndex<Todo>({ fields: ['text'], storeFields: ['done'] });
  index.addAll(startQuery().todos({ limit: 7 }));
  index.add(startQuery().todos({ limit: 8 })[0]!);
  return index.search(query).map((result) => result.id);
}
