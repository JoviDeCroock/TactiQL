import type { Client } from '@urql/core';
import { connect } from './graphql';
import { format } from './format';
import type { Column } from './mode';
import { PAGE } from './shared';

export async function todoList(client: Client, column: Column | 'none') {
  const todos = await connect(client).query((query) => query.todos({ first: PAGE }));
  return todos.map((todo) => (column === 'none' ? format(todo) : `${format(todo)} ${todo[column]}`));
}
