import { startMutation, startQuery, type Todo } from '../graphql';

// A patch's nested object with key fields is an object of its own: the query that reads it is reached.
export function NestedPatch({ todo }: { todo: Todo }) {
  const query = startQuery();
  const mutation = startMutation();
  const viewer = query.viewer!;
  const input = { id: todo.id, text: 'x' };
  return [
    viewer.name,
    // QA #18: the author is the viewer, which NestedPatchQuery reads the name of.
    () => mutation.updateTodo({ input }, { patch: { __typename: 'Todo', id: todo.id, author: { id: viewer.id, name: 'N' } } }),
    // Two deep: a related todo's author.
    () => mutation.updateTodo({ input }, {
      patch: { __typename: 'Todo', id: todo.id, related: { __typename: 'Todo', id: 'b', author: { id: viewer.id, name: 'M' } } },
    }),
    // A list of patches, one of them nested.
    () => mutation.updateTodo({ input }, {
      patch: [{ __typename: 'Todo', id: 'a', done: true }, { __typename: 'Todo', id: 'b', author: { id: viewer.id, email: null } }],
    }),
  ];
}
