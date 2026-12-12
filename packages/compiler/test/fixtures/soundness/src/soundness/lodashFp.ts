import fp from 'lodash/fp';
import { sortBy } from 'lodash/fp';
import { startQuery, type Todo } from '../graphql';

// lodash/fp's curried forms: the key comes first, and the data goes to the function the call returns
// (`LodashSortBy1x1<T>`), or to the same call as its last argument.
export function Curried() {
  return fp.sortBy<Todo>('text')(startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}

export function BothAtOnce() {
  return sortBy('done', startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}

const byText = fp.sortBy<Todo>('text');

export function Held() {
  return byText(startQuery().todos({ limit: 2 })).map((todo) => todo.id);
}

export function Filtered() {
  return fp.filter<Todo>({ done: true })(startQuery().todos({ limit: 2 })).length;
}

export function Mapped() {
  return fp.map<Todo, 'text'>('text')(startQuery().todos({ limit: 2 })).join();
}
