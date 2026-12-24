import { startQuery, type SearchResult, type Todo } from '../graphql';

// Whether a result is of a type that has the field, which no read of the field selects.
export function InBranches() {
  return startQuery().search({ text: 'x' }).map((hit) => ('author' in hit ? hit.text : hit.name));
}
const isTodo = (result: SearchResult): result is Todo => 'text' in result;
export function InPredicate() {
  return startQuery().search({ text: 'x' }).map((hit) => (isTodo(hit) ? hit.done : hit.name));
}
// A field with arguments, whose response key is another.
export function InArguments() {
  return startQuery().search({ text: 'x' }).map((hit) => (!('avatar' in hit) ? hit.text : hit.avatar({ size: 3 })));
}
export function InKeys(key: 'text' | 'name') {
  return startQuery().search({ text: 'x' }).map((hit) => key in hit);
}
export function InMethods() {
  return startQuery().search({ text: 'x' }).map((hit) => [
    hit.hasOwnProperty('author'), Object.hasOwn(hit, 'author'), Reflect.has(hit, 'name'), Object.prototype.hasOwnProperty.call(hit, 'name'),
  ]);
}
// Every todo has an author; a name that is no field is the object's own.
export function InOne() {
  const todo = startQuery().todo({ id: '1' });
  return todo && ['author' in todo, 'nothing' in todo, 'author' in { ...todo, editing: true }, 'editing' in { ...todo, editing: true }];
}
// An object the code made beside the data, and a statement after a line with no semicolon.
export function InOwn() {
  const seen: string[] = []
  const rows: (SearchResult | { draft: true; text: string })[] = [...startQuery().search({ text: 'x' }), { draft: true, text: 'mine' }]
  for (const row of rows) {
    const label = 'draft' in row
    'text' in row && seen.push(`${label} ${row.text}`)
  }
  return seen
}
