import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

type Paging = { limit: number; offset?: number };

// A spread and one of two objects in an api.query() callback: copied at the call.
export function spread(client: Client) {
  const paging: Paging = { limit: 1 };
  const promise = connect(client).query((query) => query.todos({ ...paging }).map((todo) => todo.id));
  paging.limit = 3;
  return promise;
}

export function either(client: Client, big: boolean) {
  const small: Paging = { limit: 1 };
  const large: Paging = { limit: 3, offset: 1 };
  const promise = connect(client).query((query) => query.todos(big ? large : small).map((todo) => todo.id));
  small.limit = 2;
  return promise;
}

export function whole(client: Client) {
  const paging: Paging = { limit: 1 };
  const promise = connect(client).query((query) => query.todos(paging).map((todo) => todo.id));
  paging.limit = 3;
  return promise;
}

// A nested input object changed while the request is in flight: the read checks the arguments as sent.
type Query = { limit: number; filter: { done: boolean; authorIds: string[] } };
export function nested(client: Client) {
  const args: Query = { limit: 2, filter: { done: true, authorIds: ['u1'] } };
  const promise = connect(client).query((query) => query.todos(args).map((todo) => todo.id));
  args.filter.done = false;
  args.filter.authorIds.push('u2');
  return promise;
}

// A recursive input type (TodoFilter's `and`), nested deeper than the copy was once bounded at (8), changed in flight at
// its deepest: copied whole, so the request and the read both have the value as of the call.
type Filter = { done?: boolean; and?: Filter[] };
export function recursive(client: Client) {
  const deepest: Filter = { done: true };
  let filter: Filter = deepest;
  for (let depth = 0; depth < 10; depth++) filter = { and: [filter] };
  const args = { limit: 3, filter };
  const promise = connect(client).query((query) => query.todos(args).map((todo) => todo.id));
  deepest.done = false;
  return promise;
}
