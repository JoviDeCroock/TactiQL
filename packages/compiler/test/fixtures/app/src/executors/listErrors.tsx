import { startMutation, startQuery, temporaryId } from '../graphql';

export function ListErrors(props: { id: string; size: number; options: { insert?: { into: readonly object[]; value: object } } }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit: 10 });
  const insert = { into: todos, value: {} };
  return [
    todos.map((todo) => todo.text),
    mutation.saveTodo({ input: { id: props.id } }, { optimistic: { clientMutationId: 'a', todo: { id: props.id } } }),
    mutation.deleteTodo({ id: props.id }, { optimistic: { id: props.id, done: true } }),
    mutation.deleteTodo({ id: props.id }, { optimistic: { __typename: 'TodoInput', id: props.id } }),
    mutation.deleteTodo({ id: props.id }, { remove: { id: props.id } }),
    mutation.deleteTodo({ id: props.id }, { remove: { __typename: 'Todo' } }),
    mutation.deleteTodo({ id: props.id }, { remove: { __typename: 'SaveTodoPayload' } }),
    mutation.addTodo({ text: 'a' }, { insert: { into: todos.filter((todo) => !todo.done), value: { id: temporaryId(), text: 'a' } } }),
    mutation.addTodo({ text: 'a' }, { insert }),
    mutation.addTodo({ text: 'a' }, props.options),
    mutation.addTodo({ text: 'a' }, { ...props.options }),
    mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: props.size }), value: { id: temporaryId(), text: 'a' } } }),
    mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 10 }), value: { text: 'a' } } }),
    mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), isDone: true } } }),
    mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), comments: [] } } }),
    mutation.addTodo({ text: 'a' }, { insert: { into: query.search({ text: 'a' }), value: { id: temporaryId() } } }),
  ];
}
