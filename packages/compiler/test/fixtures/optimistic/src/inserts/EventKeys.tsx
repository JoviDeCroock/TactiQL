import { startMutation, startQuery, startSubscription, temporaryId } from '../graphql';

// The config's keys decide what tells an inserted row from the list's rows: an event's and a
// mutation's. Compiled with keys: { Todo: ['text'] } and with keys: { Todo: null } as well.
export function EventKeys({ text }: { text: string }) {
  const query = startQuery();
  const subscription = startSubscription();
  const mutation = startMutation();
  subscription.todoAdded({}, { insert: { into: query.todos({ limit: 1363 }), at: 'end' } });
  // A payload: its todo leaves the lists.
  subscription.todoSaved({ remove: true });
  const add = () => mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 1363 }), value: { id: temporaryId(), text } } });
  return <ul>{query.todos({ limit: 1363 }).map((todo, index) => <li key={index} onClick={add}>{todo.text}</li>)}</ul>;
}
