import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// A private method called in the read makes `this` the live object there: an argument read of it is not copied.
export class Report {
  #limit = 1;
  api = connect({} as Client);
  #describe() {
    return `limit ${this.#limit}`;
  }
  load() {
    return this.api.query((query) => query.todos({ limit: this.#limit }).map((todo) => [todo.text, this.#describe()]));
  }
}
