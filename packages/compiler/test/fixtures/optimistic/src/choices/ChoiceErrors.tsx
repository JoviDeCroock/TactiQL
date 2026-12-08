import { startMutation, startQuery, temporaryId, type Todo } from '../graphql';

function Row({ todo }: { todo: Todo }) {
  return <li>{todo.text} {todo.author?.name}</li>;
}

// Each arm of a condition is checked alone, and reported where it is wrong.
export function ChoiceErrors({ todo, patch, bodies, quick }: { todo: Todo; patch: { id: string; done: boolean }; bodies: string[]; quick: boolean }) {
  const query = startQuery();
  const mutation = startMutation();
  const input = { id: todo.id };
  return [
    query.todos({ limit: 16 }).map((item) => <Row key={item.id} todo={item} />),
    () => mutation.updateTodo({ input }, { optimistic: quick ? { id: todo.id, done: true } : { done: false } }),
    () => mutation.updateTodo({ input }, { optimistic: patch ?? { id: todo.id, done: true } }),
    () => mutation.clearCompleted({ optimistic: quick ? [{ __typename: 'Todo', id: todo.id, done: true }] : [{ id: todo.id, done: false }] }),
    () => mutation.addTodo({ text: 'a' }, { insert: { into: query.todos({ limit: 16 }), value: quick ? { id: temporaryId(), text: 'a', author: null } : { id: temporaryId(), text: 'a' } } }),
    () => mutation.addTodo({ text: 'b' }, {
      insert: {
        into: query.todos({ limit: 16 }),
        value: { id: temporaryId(), text: 'b', author: null, comments: bodies.map((body) => (body ? { id: temporaryId(), body, author: { id: 'u1', name: 'Al' } } : null)) },
      },
    }),
  ];
}
