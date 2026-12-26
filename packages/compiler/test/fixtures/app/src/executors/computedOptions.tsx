import { startMutation, startQuery } from '../graphql';

export function ComputedOptions(props: { id: string; insertName: 'insert'; removeName: 'remove' }) {
  const mutation = startMutation();
  const q = startQuery();
  const id = props.id;
  return [
    q.todos({ limit: 10 }).map((todo) => todo.id),
    () => mutation.deleteTodo({ id }, { [props.removeName]: { __typename: 'Todo', id } }),
    () => mutation.addTodo({ text: 'a' }, { [props.insertName]: { into: q.todos({ limit: 10 }), value: { id, text: 'a', done: false, author: null, comments: [] } } }),
  ];
}
