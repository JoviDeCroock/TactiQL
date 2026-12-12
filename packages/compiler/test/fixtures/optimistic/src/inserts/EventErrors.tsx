import { startQuery, startSubscription } from '../graphql';

// Subscriptions whose events cannot go into the list, or out of the lists, as written.

// A row read with a prop: the subscription cannot ask for it with that value (TACTIQL1361).
export function Localized({ locale }: { locale: string }) {
  const query = startQuery();
  startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 1362 }), at: 'end' } });
  return <ul>{query.todos({ limit: 1362 }).map((todo) => <li key={todo.id}>{todo.text} {todo.note({ locale })}</li>)}</ul>;
}

// Events with no object for the list or the remove (TACTIQL1362).
export function Ticks() {
  const query = startQuery();
  const subscription = startSubscription();
  subscription.tick({ insert: { into: query.todos({ limit: 1363 }), at: 'end' } });
  subscription.tick({ remove: 'Todo' });
  subscription.todoDeleted({ remove: true });
  return <ul>{query.todos({ limit: 1363 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
