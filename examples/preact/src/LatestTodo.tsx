import { startSubscription } from './graphql';

export function LatestTodo() {
  const subscription = startSubscription();
  const latest = subscription.todoAdded();
  const count = subscription.todoAdded((count: number = 0) => count + 1);

  if (!latest) return <p>Nothing added yet.</p>;
  return (
    <p>
      {count} added, latest: {latest.text}
    </p>
  );
}
