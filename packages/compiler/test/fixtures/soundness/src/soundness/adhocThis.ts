import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// `this` in an api.query() callback that is not the object the call is made in: the message says what to write.
export class Report {
  limit = 1;
  api = connect({} as Client);
  // A `function` has its own `this`: what api.query() calls it with.
  run() {
    return this.api.query(function (query) {
      // @ts-expect-error: a `function` has its own `this`, typed any here; the read through it is the point
      return query.todos({ limit: this.limit }).map((todo) => todo.text);
    });
  }
  // What it says to write.
  runLocal() {
    const { limit } = this;
    return this.api.query((query) => query.todos({ limit }).map((todo) => todo.text));
  }
}

// The `this` of a plain function is what its caller makes it.
export function loose(this: { limit: number }, client: Client) {
  return connect(client).query((query) => query.todos({ limit: this.limit }).map((todo) => todo.text));
}

// What it says to write.
export function looseLocal(this: { limit: number }, client: Client) {
  const { limit } = this;
  return connect(client).query((query) => query.todos({ limit }).map((todo) => todo.text));
}

export class Described {
  limit = 1;
  describe() {
    return `limit ${this.limit}`;
  }
  // `this` handed on whole is the live object when the response is in: what it reads is not copied.
  run(client: Client) {
    return connect(client).query((query) => query.todos({ limit: this.limit }).map((todo) => [todo.text, this.describe()]));
  }
  // What it says to write.
  runLocal(client: Client) {
    const limit = this.limit;
    return connect(client).query((query) => query.todos({ limit }).map((todo) => [todo.text, this.describe()]));
  }
}
