import { startMutation, startQuery } from '../graphql';

// An optimistic value and a typed patch that write a link of a union (related) and of an
// interface (owner) on a todo a query shows, where it holds null or an object of another member.
export function RelatedPatch({ id }: { id: string }) {
  const query = startQuery();
  const mutation = startMutation();
  const todo = query.todo({ id });
  const viewer = query.viewer;
  const relate = () =>
    viewer && mutation.updateTodo({ input: { id } }, { optimistic: { id, related: { __typename: 'User', id: viewer.id, name: viewer.name }, owner: { __typename: 'Team', id: 'g1', name: 'Ops', size: 3 } } });
  const typed = () =>
    mutation.clearCompleted({ optimistic: [{ __typename: 'Todo', id, related: { __typename: 'Todo', id: 'other', text: 'Other' } }] });
  return (
    <div>
      <p>{viewer?.name}</p>
      <p>{todo?.related?.__typename === 'User' ? todo.related.name : todo?.related?.__typename === 'Todo' ? todo.related.text : '-'}</p>
      <p>{todo?.owner?.name} {todo?.owner?.__typename === 'Team' ? todo.owner.size : todo?.owner?.__typename === 'User' ? todo.owner.email : ''}</p>
      <button onClick={relate}>relate</button>
      <button onClick={typed}>typed</button>
    </div>
  );
}
