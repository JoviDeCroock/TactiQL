import fp from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';
import { byDone } from './lodashFpSorter';

// A composition the data meets only when the composed function runs: the keys cannot be tied to the data.
export function Flowed() {
  return fp.flow(fp.sortBy<Todo>('text'), fp.map<Todo, string>((todo) => todo.id))(startQuery().todos({ limit: 2 }));
}

// Made in another module.
export function Imported() {
  return byDone(startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}

export function Composed() {
  return fp.compose(fp.take(1), fp.sortBy<Todo>('done'))(startQuery().todos({ limit: 2 })).length;
}
