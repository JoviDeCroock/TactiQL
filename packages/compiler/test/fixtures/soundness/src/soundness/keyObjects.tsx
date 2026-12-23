import { sortByKeys } from 'form-defaults';
import { startQuery } from '../graphql';

// Keys written as objects (match-sorter's `{ key: 'author.name', threshold }`), where the library takes a path or a
// function of the item: a path written there selects what it names, in place or in a module const; one known only when
// the program runs is said. Each was dropped, with nothing said.
const byText = [{ key: 'text', threshold: 1 }];

export function KeyObjectPath({ query }: { query: string }) {
  const todos = startQuery().todos({ limit: 2 });
  return <>{sortByKeys(todos, query, { keys: [{ key: 'author.name', threshold: 1 }, { key: 'tags', minRanking: 2 }] }).map((todo) => todo.id)}</>;
}

export function KeyObjectConst({ query }: { query: string }) {
  const todos = startQuery().todos({ limit: 2 });
  return <>{sortByKeys(todos, query, { keys: byText }).map((todo) => todo.id)}</>;
}

export function KeyObjectRuntime({ query, field }: { query: string; field: string }) {
  const todos = startQuery().todos({ limit: 2 });
  return <>{sortByKeys(todos, query, { keys: [{ key: field }] }).map((todo) => todo.id)}</>;
}

export function KeyObjectTemplate({ query, field }: { query: string; field: string }) {
  const todos = startQuery().todos({ limit: 2 });
  return <>{sortByKeys(todos, query, { keys: [{ key: `author.${field}` }] }).map((todo) => todo.id)}</>;
}
