import _, {
  at, chain, differenceBy, every, filter, find, findLast, get, groupBy, has, keyBy, map, maxBy, minBy, omit, orderBy, pick, reject,
  some, sortBy, sumBy, takeWhile, uniqBy,
} from 'lodash';
import { startQuery } from '../graphql';

// Each form compiled against @types/lodash as published: a string, a list of strings, a `[key, value]` pair or an object
// literal at a parameter whose type admits a key of the type parameter the data fills (`PropertyName`, `PropertyPath`,
// `[PropertyName, any]`, `PartialShallow<T>`) names that field, whatever the function is called.
export function SortBy() {
  return sortBy(startQuery().todos({ limit: 2 }), 'text').map((todo) => todo.id);
}

export function OrderBy() {
  return orderBy(startQuery().todos({ limit: 2 }), ['done'], ['desc']).map((todo) => todo.id);
}

export function UniqBy() {
  return uniqBy(startQuery().todos({ limit: 2 }), 'text').length;
}

export function MapKey() {
  return map(startQuery().todos({ limit: 2 }), 'text').join();
}

export function GetPath() {
  return get(startQuery().todo({ id: '1' })!, 'author.name');
}

export function PickStringified() {
  return JSON.stringify(pick(startQuery().todo({ id: '1' })!, ['done']));
}

export function SumBy() {
  return sumBy(startQuery().todos({ limit: 2 }), 'done');
}

export function MaxBy() {
  return maxBy(startQuery().todos({ limit: 2 }), 'text')?.id;
}

export function FilterShape() {
  return filter(startQuery().todos({ limit: 2 }), { done: true }).length;
}

export function FindPair() {
  return find(startQuery().todos({ limit: 2 }), ['text', 'x'])?.id;
}

export function KeyByKeys() {
  return Object.keys(keyBy(startQuery().todos({ limit: 2 }), 'text'));
}

export function Predicates() {
  const todos = startQuery().todos({ limit: 2 });
  return [reject(todos, 'done').length, some(todos, ['text', 'a']), every(todos, 'done'), findLast(todos, 'done')?.id, takeWhile(todos, 'done').length];
}

export function ByKey() {
  const todos = startQuery().todos({ limit: 2 });
  return [minBy(todos, 'text')?.id, differenceBy(todos, [], 'done').length];
}

export function Paths() {
  const todo = startQuery().todo({ id: '1' })!;
  // `omit` leaves the keys out of its copy and reads none of them: not `tags`, nor `comments`, which takes arguments.
  return [has(todo, 'text'), at(todo, ['done']).length, omit(todo, ['tags']).author?.name, omit(todo, ['comments']).text];
}

// A chain: the wrapper's methods are declared on an interface over the data's type, so what each names of it is read.
export function Wrapped() {
  return _(startQuery().todos({ limit: 2 })).sortBy('text').map((todo) => todo.id).value();
}

export function Chained() {
  return chain(startQuery().todos({ limit: 2 })).orderBy('done').map((todo) => todo.id).value();
}

export function GroupedEntries() {
  return Object.entries(groupBy(startQuery().todos({ limit: 2 }), 'done')).map(([done, todos]) => done + todos.map(({ text }) => text).join());
}

export function PickChecked() {
  const todo = startQuery().todo({ id: '1' });
  return todo && JSON.stringify(pick(todo, ['done']));
}
