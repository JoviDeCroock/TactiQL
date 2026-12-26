import { startMutation, startQuery } from '../graphql';

export function OptionErrors(props: { id: string; abstractType: 'Todo' | 'User'; removal: { remove: { __typename: 'Todo'; id: string } }; unknown: any }) {
  const mutation = startMutation();
  const q = startQuery();
  const id = props.id;
  const spread = { id: props.id, done: true };
  const object = { id: props.id, done: true };
  const typename = props.abstractType;
  const keyless = { __typename: 'SaveTodoPayload' as const };
  return [
    q.todos({ limit: 10 }).map((todo) => todo.id),
    () => mutation.updateTodo({ input: { id } }, { optimistic: { ...spread } }),
    () => mutation.saveTodo({ input: { id } }, { optimistic: { todo: object } }),
    () => mutation.pin({ id }, { optimistic: { __typename: String(typename), id, done: true } }),
    () => mutation.deleteTodo({ id }, { remove: keyless }),
    () => mutation.deleteTodo({ id }, props.removal),
    () => mutation.deleteTodo({ id }, { ...props.removal }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: q.todos({ limit: Math.random() }), value: { id } } }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: q.todos({ limit: 10 }), value: { id, author: { id: 'u2', bogus: 1 } } } }),
    () => mutation.deleteTodo({ id }, props.unknown),
  ];
}
