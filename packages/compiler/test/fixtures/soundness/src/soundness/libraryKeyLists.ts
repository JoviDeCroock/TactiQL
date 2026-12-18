import { ListIndex } from 'keyed-search';
import { startQuery } from '../graphql';

// Options typed by the rows' type parameter that name fields in lists of plain strings (minisearch's `fields: string[]` of
// `Options<T>`): each string that names a field is selected, as one at a member typed `string` is (MUI's `field`).
export function Listed(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 1 }), { fields: ['text'], storeFields: ['done', 'author.name'] });
  return index.search(query).map((result) => result.id);
}
const OPTIONS = { fields: ['text', 'done'] as const };
export function OptionsAsConst(query: string) {
  // @ts-expect-error: `fields` is a mutable string[], as minisearch's is; options held `as const` are the form under test
  const index = new ListIndex(startQuery().todos({ limit: 2 }), { ...OPTIONS });
  return index.search(query).map((result) => result.id);
}
// A list of strings none of which names a field is no list of keys (`stopWords`).
export function NotKeys(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 3 }), { fields: ['text'], stopWords: ['the', 'a'] });
  return index.search(query).map((result) => result.id);
}
// Said: a string not known here, one that names no field, a list not seen (a parameter, a spread, a const list the
// package is handed and may change, options held in a const typed `string[]`).
export function NotKnown(query: string, field: string) {
  const index = new ListIndex(startQuery().todos({ limit: 4 }), { fields: ['text', field] });
  return index.search(query).map((result) => result.id);
}
export function NoSuchField(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 5 }), { fields: ['text', 'title'] });
  return index.search(query).map((result) => result.id);
}
export function Given(query: string, fields: string[]) {
  const index = new ListIndex(startQuery().todos({ limit: 6 }), { fields });
  return index.search(query).map((result) => result.id);
}
const FIELDS = ['text'];
export function Spread(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 7 }), { fields: [...FIELDS] });
  return index.search(query).map((result) => result.id);
}
export function InConst(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 8 }), { fields: FIELDS });
  return index.search(query).map((result) => result.id);
}
const HELD = { fields: ['text'] };
export function OptionsInConst(query: string) {
  const index = new ListIndex(startQuery().todos({ limit: 9 }), HELD);
  return index.search(query).map((result) => result.id);
}
