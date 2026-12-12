import { prop, sortBy } from 'ramda';
import { prop as propOf } from 'remeda';
import type { Todo } from '../graphql';
import { startQuery } from '../graphql';

// A function a library call makes, called with the data later: the key the call that made it names is the data's.
export function RamdaProp() {
  return prop('text')(startQuery().todo({ id: '1' })!);
}

export function RemedaProp() {
  return propOf<Todo, 'text'>('text')(startQuery().todo({ id: '1' })!);
}

// Its key in a function another call made (`prop('text')` handed to `sortBy`) meets the data only when it runs: TACTIQL1013.
export function SortByProp() {
  return sortBy<Todo>(prop('text'))(startQuery().todos({ limit: 2 })).map((todo) => todo.id).join();
}
