import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// `this` in an api.query() callback, where it is the instance or the object the call is made
// in: what the callback reads of it is copied when the call is made. Each function starts a
// call, changes the object while the request is in flight, and returns what the read made of
// the response: the argument and the guard as of the call.

export class Store {
  limit = 1;
  wide = false;
  client: Client;
  constructor(client: Client) {
    this.client = client;
  }
  // An arrow field.
  load = () => {
    const promise = connect(this.client).query((query) => query.todos({ limit: this.limit }).map((todo) => (this.wide ? todo.id : todo.text)));
    this.limit = 2;
    this.wide = true;
    return promise;
  };
  // A method, with an arrow in the callback.
  run() {
    const promise = connect(this.client).query((query) => {
      const read = () => this.wide;
      return query.todos({ limit: this['limit'] }).map((todo) => (read() ? todo.id : todo.text));
    });
    this.limit = 2;
    this.wide = true;
    return promise;
  }
  // An accessor.
  get pending() {
    const promise = connect(this.client).query((query) => query.todos({ limit: this.limit }).map((todo) => todo.text));
    this.limit = 2;
    return promise;
  }
}

export function load(client: Client) {
  return new Store(client).load();
}

export function run(client: Client) {
  return new Store(client).run();
}

export function pending(client: Client) {
  return new Store(client).pending;
}

// A method of an object literal.
export function literal(client: Client) {
  const store = {
    limit: 1,
    nested: { wide: false },
    load() {
      const promise = connect(client).query((query) => query.todos({ limit: this.limit }).map((todo) => (this.nested?.wide ? todo.id : todo.text)));
      this.limit = 2;
      this.nested.wide = true;
      return promise;
    },
  };
  return store.load();
}
