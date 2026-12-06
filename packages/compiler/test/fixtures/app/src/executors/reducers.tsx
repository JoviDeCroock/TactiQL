import { startQuery, startSubscription, type Todo } from '../graphql';

export function Wrapped() {
  const subscription = startSubscription();
  const texts = subscription.todoAdded({}, ((_: string | undefined, todo: Todo) => todo.text));
  const ids = subscription.todoAdded({}, ((_: string | undefined, todo: Todo) => todo.id) satisfies (previous: string | undefined, todo: Todo) => string);
  return [texts, ids];
}

export function OtherData() {
  const subscription = startSubscription();
  const todo = startQuery().todo({ id: 'a' });
  return subscription.todoAdded<Todo | null>({}, () => todo)?.text;
}

export function PreviousOrEvent() {
  const subscription = startSubscription();
  const first = subscription.todoAdded({}, (previous: Todo | undefined, event) => previous ?? event);
  return first?.done;
}

export function Closure() {
  const subscription = startSubscription();
  const todo = startQuery().todo({ id: 'b' });
  const pick = (_: Todo | null | undefined, event: Todo) => (event.done ? todo : event);
  return subscription.todoAdded({}, pick)?.author;
}

export function PreviousFromElsewhere() {
  const subscription = startSubscription();
  const todo = startQuery().todo({ id: 'c' });
  const pickPrevious = (previous: Todo | null | undefined, event: Todo) => (previous?.done ? todo : event);
  return subscription.todoAdded({}, pickPrevious);
}
