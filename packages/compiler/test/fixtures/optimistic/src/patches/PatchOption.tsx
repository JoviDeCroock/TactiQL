import { startMutation, startQuery, temporaryId, type Todo } from '../graphql';

// `patch` beside any mutation: objects the result does not return, and the root's own values.
export function PatchOption({ todo }: { todo: Todo }) {
  const query = startQuery();
  const todos = query.todos({ limit: 5 });
  const mutation = startMutation();
  return [
    todos.map((each) => each.text).join(),
    // An object: alone, with optimistic, with insert and with remove.
    () => mutation.updateTodo({ input: { id: todo.id, text: 'x' } }, { patch: { __typename: 'Todo', id: 'other', commentCount: todo.commentCount + 1 } }),
    () => mutation.updateTodo({ input: { id: todo.id, text: 'x' } }, {
      optimistic: { id: todo.id, text: 'x' },
      patch: [{ __typename: 'Todo', id: 'other', done: true }, { __typename: 'Query', openCount: query.openCount - 1 }],
    }),
    () => mutation.addTodo({ text: 'new' }, {
      insert: { into: query.todos({ limit: 5 }), value: { id: temporaryId(), text: 'new', done: false, commentCount: 0 } },
      patch: { __typename: 'Query', openCount: query.openCount + 1 },
    }),
    // A list, a payload wrapper and a scalar.
    () => mutation.addTodos({ texts: ['a'] }, { patch: { __typename: 'Query', openCount: query.openCount + 1 } }),
    () => mutation.saveTodo({ input: { id: todo.id } }, { patch: { __typename: 'User', id: 'u1', name: 'Ada' } }),
    () => mutation.deleteTodo({ id: todo.id }, { remove: todo, patch: { __typename: 'Query', openCount: query.openCount - 1 } }),
    () => mutation.clearCompleted({ patch: todos.map((each) => ({ __typename: 'Todo' as const, id: each.id, commentCount: 0 })) }),
  ];
}
