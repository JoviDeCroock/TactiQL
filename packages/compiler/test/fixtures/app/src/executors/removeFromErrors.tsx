import { startMutation, startQuery } from '../graphql';

// Not a feed: a list read from a query.
export function NotAFeed() {
  const query = startQuery();
  const todos = query.todos({ limit: 10 });
  const mutation = startMutation();
  const drop = (index: number) => mutation.deleteTodo({ id: todos[index]!.id }, { remove: { from: todos, value: todos[index]! } });
  return [todos.map((todo) => todo.text), drop];
}
