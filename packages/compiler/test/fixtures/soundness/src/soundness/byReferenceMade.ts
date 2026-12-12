import { indexBy, prop, sortBy } from 'ramda';
import { startQuery } from '../graphql';

// A function another call makes, generic in its own parameter, handed where rows go: TACTIQL1055, not nothing.
export function SortByProp() {
  return sortBy(prop('text'), startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}

export function IndexByProp() {
  return Object.keys(indexBy(prop('text'), startQuery().todos({ limit: 2 }))).length;
}
