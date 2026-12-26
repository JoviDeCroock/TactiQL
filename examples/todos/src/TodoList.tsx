import { Suspense, useState, type FormEvent } from 'react';
import { useClient } from 'urql';
import { todoDetails } from './details';
import { connect, isRefreshing, refetch, startMutation, startQuery, temporaryId } from './graphql';
import { TodoDetails } from './TodoDetails';
import { TodoItem } from './TodoItem';
import { ViewerContext } from './viewer';

export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
  const query = startQuery();
  const mutation = startMutation();
  const todos = query.todos({ limit });
  const [toggled, setToggled] = useState<string>();
  const [details, setDetails] = useState<string>();
  const [status, setStatus] = useState('');
  const api = connect(useClient());

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text')).trim();
    form.reset();
    // Arguments are evaluated right here, when the mutation runs. The new todo shows on
    // top of the list at once (the server puts it there too), with every field the list's
    // rows read: no comments yet, and the viewer as its author (this query reads the
    // viewer's name and avatar, which the rows show of an author). The list is refetched
    // with the server's todo when the mutation returns.
    const todo = await mutation.addTodo(
      { text },
      { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, status: 'OPEN', author: query.viewer, comments: [] } } },
    );
    // What is read from the result is what the mutation selects.
    setStatus(`Added “${todo.text}” for ${todo.author.name}`);
  }

  return (
    // The viewer is provided to everything below: TodoItem and TodoDetails read it.
    <ViewerContext value={query.viewer}>
    <section>
      <p>
        Signed in as {query.viewer.name}, {todos.length} todos, {query.openCount} open{' '}
        {/* While the list is asked again (this button, or a mutation's refetch) it stays on screen and
            the button waits: isRefreshing(query). */}
        <button disabled={isRefreshing(query)} onClick={() => void refetch(query).catch(() => setStatus('Could not refresh'))}>Refresh</button>{' '}
        <img src={query.viewer.avatar({ size: 24 })} alt="" width={24} height={24} />
      </p>
      <ul>
        {todos.map((todo) => (
          // Hovering starts the details' request, so a click usually shows them at once.
          <li key={todo.id} onMouseEnter={() => void api.preload(todoDetails, todo.id)}>
            <TodoItem todo={todo} onToggle={(t) => setToggled(`Marked “${t.text}” ${t.status === 'OPEN' ? 'done' : 'open'}`)} />{' '}
            <button onClick={() => setDetails(todo.id)}>Details</button>{' '}
            {/* deleteTodo returns a Boolean: remove names the todo it takes off every list while it runs. */}
            <button onClick={() => void mutation.deleteTodo({ id: todo.id }, { remove: todo })}>Delete</button>
            {showComments && (
              <ul>
                {todo.comments({ first: 2 }).map((comment) => (
                  <li key={comment.id}>
                    {comment.author.name}: {comment.body}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {/* markDone returns a Boolean: its patch names every object it changes, typed. Each todo the
          screen shows open is done, and the open count, which no todo carries, is as many fewer
          (the list shows `limit` todos: others may be open). On success the queries that show
          them are asked again for the server's values (tactiql print TodoList_markDoneMutation). */}
      <button
        onClick={() => {
          const open = todos.filter((todo) => todo.status === 'OPEN');
          void mutation.markDone(
            { ids: open.map((todo) => todo.id) },
            {
              patch: [
                ...open.map((todo) => ({ __typename: 'Todo' as const, id: todo.id, status: 'DONE' as const })),
                { __typename: 'Query', openCount: query.openCount - open.length },
              ],
            },
          );
        }}
      >
        Mark all done
      </button>
      <form onSubmit={onSubmit}>
        <input name="text" placeholder="What needs doing?" required /> <button>Add</button> <output>{status}</output>
      </form>
      {toggled && <p>{toggled}</p>}
      {details && (
        <Suspense fallback={<p>Loading details…</p>}>
          <TodoDetails id={details} />
        </Suspense>
      )}
    </section>
    </ViewerContext>
  );
}
