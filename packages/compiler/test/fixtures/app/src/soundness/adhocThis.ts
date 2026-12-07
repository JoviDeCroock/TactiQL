import { connect, type Client } from '../graphql';

// `this` in an api.query() callback is not copied at the call: the message says what to write.
export class Report {
  limit = 1;
  api = connect({} as Client);
  run() {
    return this.api.query((query) => query.todos({ limit: this.limit }).map((todo) => todo.text));
  }
  // What it says to write.
  runLocal() {
    const { limit } = this;
    return this.api.query((query) => query.todos({ limit }).map((todo) => todo.text));
  }
}
