import { connect, type Client, type TodoConnection } from '../graphql';

// `api.query()` computes its variables when the call runs. A condition on what the call
// returns, or on something set or declared after it, is not known then: the fields
// under it are fetched regardless.
export async function cursorLoop(client: Client): Promise<string[]> {
  const api = connect(client);
  const texts: string[] = [];
  let cursor: string | null = null;
  do {
    const after: string | null = cursor;
    const page: TodoConnection = await api.query((query) => query.todoPages({ first: 10, after }));
    for (const edge of page.edges) texts.push(edge.node.text);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return texts;
}

export async function writtenAfter(client: Client, flags: { detailed: boolean }): Promise<string[]> {
  let detailed = false;
  const todos = await connect(client).query((query) => query.todos({ limit: 10 }));
  detailed = flags.detailed;
  return todos.map((todo) => (detailed ? todo.text : todo.id));
}

export async function declaredAfter(client: Client, flags: { detailed: boolean }): Promise<string[]> {
  const todos = await connect(client).query((query) => query.todos({ limit: 10 }));
  const later = flags.detailed;
  return todos.map((todo) => (later ? todo.text : todo.id));
}

// Known when the call runs and unchanged afterwards: still a variable.
export async function knownBefore(client: Client, detailed: boolean): Promise<string[]> {
  const todos = await connect(client).query((query) => query.todos({ limit: 10 }));
  return todos.map((todo) => (detailed ? todo.text : todo.id));
}

// Inside the callback, a value set later is the call's own: evaluated when it runs.
export async function insideCallback(client: Client, flags: { detailed: boolean }): Promise<string[]> {
  let detailed = flags.detailed;
  const texts = await connect(client).query((query) => query.todos({ limit: 10 }).map((todo) => (detailed ? todo.text : todo.id)));
  detailed = false;
  return texts;
}
