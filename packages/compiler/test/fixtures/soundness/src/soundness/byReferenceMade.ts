import { indexBy, prop, sortBy } from 'ramda';
import { prop as propOf, sortBy as sortRows } from 'remeda';
import { startQuery } from '../graphql';

// A function another call makes, handed where rows go, whose type names what it reads: those fields.
export function SortByProp() {
  return sortBy(prop('text'), startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}

export function IndexByProp() {
  return Object.keys(indexBy(prop('text'), startQuery().todos({ limit: 2 }))).length;
}

export function SortRowsByProp() {
  return sortRows(startQuery().todos({ limit: 2 }), propOf('text')).map((todo) => todo.id);
}

// One that names a field the data lacks is not followed so: TACTIQL1055.
export function SortByMissing() {
  // @ts-expect-error: a field Todo does not have, on purpose
  return sortBy(prop('missing'), startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}
