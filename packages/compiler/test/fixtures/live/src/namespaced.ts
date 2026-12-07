import * as queries from './queries';

// Members of a namespace import: the live query, and a computed signal of the module.
export function avatar() {
  return queries.viewer.data.value?.avatar({ size: 6 });
}

export function authorName() {
  return queries.author.value.name;
}

export const leaked = [queries.todo];
