import { connect, startQuery } from '../graphql';
import type { Client } from '@tactiql/runtime/react';

// connect(client).subscription takes insert and remove as a component's subscription does: each
// event goes into the list, or out of the lists, and nothing is asked.
export function ConnectEvents({ client }: { client: Client }) {
  const query = startQuery();
  const listen = async () => {
    for await (const todo of connect(client).subscription.todoAdded({}, { insert: { into: query.todos({ limit: 1364 }), at: 'end' } })) console.log(todo.id);
  };
  const forget = async () => {
    for await (const id of connect(client).subscription.todoDeleted({ remove: 'Todo' })) console.log(id);
  };
  return <ul onClick={() => void listen().then(forget)}>{query.todos({ limit: 1364 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
