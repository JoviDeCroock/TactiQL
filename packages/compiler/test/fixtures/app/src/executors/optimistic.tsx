import { startMutation } from '../graphql';

export function Optimistic(props: { id: string; done: boolean }) {
  const mutation = startMutation();
  const toggle = () =>
    mutation.updateTodo({ input: { id: props.id } }, { optimistic: { id: props.id, done: !props.done } }).then((todo) => todo?.text);
  const assign = (name: string) =>
    mutation.updateTodo({ input: { id: props.id } }, { context: {}, optimistic: { id: props.id, author: { id: 'me', name } } });
  const unassign = () => mutation.updateTodo({ input: { id: props.id } }, { optimistic: { id: props.id, author: null } });
  const pin = () => mutation.pin({ id: props.id }, { optimistic: { __typename: 'Todo', id: props.id, done: true } });
  // A list of scalars is a value like any other: it is replaced whole.
  const tag = (options: { context: {} }) => mutation.updateTodo({ input: { id: props.id } }, { ...options, optimistic: { id: props.id, tags: ['urgent'] } });
  return [toggle, assign, unassign, pin, tag];
}
