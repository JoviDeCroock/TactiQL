import { pickAll, pickBy, type PickOptions } from 'keyed-search';
import { startQuery, type Todo } from '../graphql';
import { pickFor } from './libraryKeysUnseenShared';

// Options the compiler cannot see, whose member typed plain `string` names the field the package reads of the rows
// (a parameter, a prop, another module's value it does not open): which field is not known here, so it is said.
export function Given(options: PickOptions<Todo>) {
  return pickBy(startQuery().todos({ limit: 1 }), options).map((todo) => todo.id);
}
export function FromProps(props: { options: PickOptions<Todo> }) {
  return pickBy(startQuery().todos({ limit: 2 }), props.options).map((todo) => todo.id);
}
export function Imported(field: string) {
  return pickBy(startQuery().todos({ limit: 3 }), pickFor(field)).map((todo) => todo.id);
}
// Its type names the fields (`'text' | 'done'`): each is selected, nothing said.
export function Narrowed(options: { field: 'text' | 'done' }) {
  return pickBy(startQuery().todos({ limit: 4 }), options).map((todo) => todo.id);
}
// A list of them not seen is said as one written in the call is (`fields: string[]`).
export function ListGiven(options: { fields: string[] }) {
  return pickAll(startQuery().todos({ limit: 5 }), options).map((todo) => todo.id);
}
