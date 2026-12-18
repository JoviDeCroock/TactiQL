import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// An argument that reads an object the callback also uses whole: its properties are not copied.
export function wholeArgument(client: Client) {
  const api = connect(client);
  const settings = { limit: 1, tags: ['a'] };
  return api.query((query) => query.todos({ limit: settings.limit }).map((todo) => [todo.id, Object.keys(settings).length]));
}

// What the message says to write.
export function wholeArgumentFixed(client: Client) {
  const api = connect(client);
  const settings = { limit: 1, tags: ['a'] };
  const limit = settings.limit;
  return api.query((query) => query.todos({ limit }).map((todo) => [todo.id, Object.keys(settings).length]));
}
