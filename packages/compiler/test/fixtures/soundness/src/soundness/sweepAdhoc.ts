import { connect, type Todo, type User } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// api.query() captures with a feature of the rounds merged since: a registry's callbacks, a
// value every query computes passed on as an argument, a hidden call between the guard and
// the read, `this` (written as sweepErrors.ts's message says) and a spread of arguments.
// Each changes what it captured while the request is in flight.

const columns = [
  { title: 'Text', cell: (todo: Todo) => todo.text },
  { title: 'Author', cell: (todo: Todo) => todo.author?.name },
];
const SIZES = { avatar: 40 as number };
function avatarOf(user: User, size: number) {
  return user.avatar({ size: size * 2 });
}

export function registry(client: Client) {
  const settings = { limit: 1 };
  const promise = connect(client).query((query) => query.todos({ limit: settings.limit }).map((todo) => columns.map(({ cell }) => cell(todo))));
  settings.limit = 3;
  return promise;
}

export function ambient(client: Client) {
  const settings = { limit: 1 };
  const promise = connect(client).query((query) => query.todos({ ...settings }).map((todo) => todo.author && avatarOf(todo.author, SIZES.avatar)));
  settings.limit = 3;
  return promise;
}

export function hidden(client: Client, f: () => void) {
  const flags = { on: false };
  const promise = connect(client).query((query) => {
    const todos = query.todos({ limit: 1 });
    [1].forEach(f);
    return flags.on ? todos.map((todo) => todo.text) : todos.map((todo) => todo.id);
  });
  flags.on = true;
  return promise;
}

class Board {
  limit = 1;
  wide = false;
  client: Client;
  constructor(client: Client) {
    this.client = client;
  }
  load() {
    const promise = connect(this.client).query((query) =>
      query.todos({ limit: this.limit, offset: 0 } as { limit: number; offset: number }).map((todo) => (this.wide ? columns.map(({ cell }) => cell(todo)) : todo.id)),
    );
    this.limit = 3;
    this.wide = true;
    return promise;
  }
}

export function board(client: Client) {
  return new Board(client).load();
}
