import { connect } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// A spread of `this` holds more than the arguments: the message says what to write (sweepAdhoc.ts's Board).
export class Board {
  limit = 1;
  wide = false;
  client: Client;
  constructor(client: Client) {
    this.client = client;
  }
  load() {
    return connect(this.client).query((query) => query.todos({ ...this, offset: 0 } as { limit: number; offset: number }).map((todo) => todo.id));
  }
}
