import { filter, flatMap, invokeMap, iteratee, map, matches, omit, pick, property, result, sortBy } from 'lodash';
import { startQuery } from '../graphql';

// A key known only at run time: the field it names cannot be selected (TACTIQL1013).
export function SortedByParameter(key: string) {
  return sortBy(startQuery().todos({ limit: 2 }), key).map((todo) => todo.id);
}

// An iteratee made by another call: a function the data is handed to (TACTIQL1055).
export function Matches() {
  return filter(startQuery().todos({ limit: 2 }), matches({ done: true })).length;
}

export function Property() {
  return map(startQuery().todos({ limit: 2 }), property('author.name')).join();
}

export function Iteratee() {
  return sortBy(startQuery().todos({ limit: 2 }), iteratee('text')).length;
}

// A parameter typed `any` or a key that is not one of the data's: the library may read any field (TACTIQL1352).
export function FlatMapped() {
  return flatMap(startQuery().todos({ limit: 2 }), 'text').join();
}

export function Invoked() {
  return invokeMap(startQuery().todos({ limit: 2 }), 'toString').join();
}

export function Resulted() {
  return String(result(startQuery().todo({ id: '1' })!, 'text'));
}

// What an omit leaves is every other field, and a pick of data that may be null is typed as an omit's result: whole data
// handed to JSON.stringify (TACTIQL1351).
export function OmitStringified() {
  return JSON.stringify(omit(startQuery().todo({ id: '1' })!, ['text']));
}

export function PickOfMaybeStringified() {
  return JSON.stringify(pick(startQuery().todo({ id: '1' }), ['done']));
}

// Held in a name, the help says to check it first: `todo && JSON.stringify(pick(todo, ['done']))`, a pick of the fields it names.
export function PickOfMaybeNamed() {
  const todo = startQuery().todo({ id: '1' });
  return JSON.stringify(pick(todo, ['done']));
}
