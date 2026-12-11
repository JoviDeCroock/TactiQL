import { startQuery, startSubscription, type Todo } from '../graphql';

// Each event of a subscription goes into a list (insert) or out of the lists (remove): the
// subscription selects what the list's rows read, and nothing is asked.

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} {todo.done ? 'done' : ''} {todo.author?.name} {todo.note({ locale: 'en' })}</li>;
}

export function Events() {
  const query = startQuery();
  const subscription = startSubscription();
  subscription.todoAdded({}, { insert: { into: query.todos({ limit: 1361 }), at: 'end' } });
  // A payload: its todo goes in.
  subscription.todoSaved({ insert: { into: query.todos({ limit: 1361 }) } });
  // The ID of the todo to remove.
  subscription.todoDeleted({ remove: 'Todo' });
  return <ul>{query.todos({ limit: 1361 }).map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
