'use client';
import { useClient } from 'urql';
import { connect, startMutation, startQuery, useAction } from '../../../graphql';
import { todoById } from '../../../queries';
import { toggleOnServer } from '../../actions';

/** Live data: the definition the page fetched, hydrated, and updated by mutations. */
export function LiveStatus({ id }: { id: string }) {
  const todo = startQuery(todoById, id);
  const mutation = startMutation();
  const api = connect(useClient());
  // A mutation from the client, shown at once (optimistic): the recommended form.
  const [toggle, toggling] = useAction(async (status: 'OPEN' | 'DONE') => {
    await mutation.toggleTodo({ id }, { optimistic: { id, status: status === 'DONE' ? 'OPEN' : 'DONE' } });
  });
  // A server action: its result goes to the tab's client.
  const [toggleThere, togglingThere] = useAction(async () => api.accept(await toggleOnServer(id)));
  if (!todo) return null;
  return (
    <p>
      <span id="status">{todo.status}</span>{' '}
      <button id="toggle" disabled={toggling} onClick={() => toggle(todo.status)}>Toggle</button>{' '}
      <button id="toggle-server" disabled={togglingThere} onClick={() => toggleThere()}>Toggle on the server</button>
    </p>
  );
}
