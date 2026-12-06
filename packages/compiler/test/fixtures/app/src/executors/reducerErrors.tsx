import { startSubscription, type Todo } from '../graphql';

const keep = (_: Todo | undefined, todo: Todo) => todo;
const drop = (previous: Todo | undefined) => previous;

export function Untraceable(props: { fold: boolean }) {
  const subscription = startSubscription();
  return subscription.todoAdded({}, props.fold ? keep : drop)?.text;
}
