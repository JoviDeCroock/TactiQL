import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// What an api.query() callback reads of private names of `this` is copied at the call, under a
// key of its own. Each method changes what it read while the request is on its way.
export class Report {
  #offset = 1;
  #done = false;
  #limit = 1;
  api = connect({} as Client);
  // In an argument.
  argument() {
    const result = this.api.query((query) => query.todos({ limit: 2, offset: this.#offset }).map((todo) => todo.text));
    this.#offset = 0;
    return result;
  }
  // In the read only.
  body() {
    const result = this.api.query((query) => query.todos({ limit: 3 }).filter((todo) => todo.done === this.#done).map((todo) => todo.text));
    this.#done = true;
    return result;
  }
  // Both.
  both() {
    const result = this.api.query((query) => query.todos({ limit: this.#limit }).map((todo) => [todo.text, this.#limit]));
    this.#limit = 2;
    return result;
  }
  get #size() {
    return this.#limit + 1;
  }
  // A private accessor: it runs at the call.
  accessor() {
    const result = this.api.query((query) => query.todos({ limit: this.#size }).map((todo) => todo.text));
    this.#limit = 5;
    return result;
  }
  // A brand check, in an argument and in the read.
  brand() {
    return this.api.query((query) => query.todos({ limit: #offset in this ? 1 : 3 }).map((todo) => [todo.text, #done in this]));
  }
  #describe() {
    return `limit ${this.#limit}`;
  }
  // A private method called in the read: `this` is the live object there.
  method() {
    return this.api.query((query) => query.todos({ limit: 1 }).map((todo) => [todo.text, this.#describe()]));
  }
  // What the message of a private method called with an argument read of `this` says to write.
  advised() {
    const limit = this.#limit;
    const result = this.api.query((query) => query.todos({ limit }).map((todo) => [todo.text, this.#describe()]));
    this.#limit = 2;
    return result;
  }
}

export class Statics {
  static #limit = 1;
  static api = connect({} as Client);
  // The `this` of a static method is the class.
  static load() {
    const result = this.api.query((query) => query.todos({ limit: this.#limit }).map((todo) => [todo.text, this.#limit]));
    this.#limit = 2;
    return result;
  }
}

export const argument = () => new Report().argument();
export const body = () => new Report().body();
export const both = () => new Report().both();
export const accessor = () => new Report().accessor();
export const brand = () => new Report().brand();
export const method = () => new Report().method();
export const advised = () => new Report().advised();
export const load = () => Statics.load();
