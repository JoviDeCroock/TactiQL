import { defineQuery, startQuery } from '../graphql';

/** Two roots of different types in one tuple: each slot's reads go under its own root. */
export const pair = defineQuery((query) => [query.todos({ limit: 1 })[0], query.viewer] as const);

/** Either of two roots: each branch's reads go under its own root. */
export const either = defineQuery((query, mine: boolean) => (mine ? query.todo({ id: '1' }) : query.viewer));

/** Objects made around the data: what readers read through them is selected. */
export const rows = defineQuery((query) => query.todos({ limit: 3 }).map((todo) => ({ todo, label: todo.text })));

export function readPair() {
  const [todo, user] = startQuery(pair);
  return [todo?.text, user?.name];
}

export function readEither(mine: boolean) {
  const result = startQuery(either, mine);
  return result?.__typename === 'Todo' ? result.text : result?.name;
}

export function readRows() {
  return startQuery(rows).filter((row) => row.label).map((row) => row.todo.author?.name);
}
