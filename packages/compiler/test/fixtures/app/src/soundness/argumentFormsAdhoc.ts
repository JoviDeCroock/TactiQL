import { connect, type Client } from '../graphql';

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
