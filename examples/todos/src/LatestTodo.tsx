import { startSubscription } from './graphql';
import { TodoItem } from './TodoItem';

export function LatestTodo() {
  const subscription = startSubscription();
  // The latest event; `undefined` until the first one arrives.
  const latest = subscription.todoAdded();
  // A reducer folds the events into a value instead.
  const count = subscription.todoAdded((count: number = 0) => count + 1);

  if (!latest) return <p>Nothing added yet.</p>;
  return (
    <p>
      {count} added, latest: <TodoItem todo={latest} />
    </p>
  );
}
