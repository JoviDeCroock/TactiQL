import { Suspense, useState } from 'react';
import { useClient } from 'urql';
import { todoDetails } from './details';
import { connect, refetch, startQuery } from './graphql';
import { TodoDetails } from './TodoDetails';
import { TodoItem } from './TodoItem';
import { ViewerContext } from './viewer';

export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit });
  const [toggled, setToggled] = useState<string>();
  const [details, setDetails] = useState<string>();
  const api = connect(useClient());

  return (
    // The viewer is provided to everything below: TodoItem and TodoDetails read it.
    <ViewerContext value={query.viewer}>
    <section>
      <p>
        Signed in as {query.viewer.name}, {todos.length} todos{' '}
        <button onClick={() => refetch(query)}>Refresh</button>
      </p>
      <ul>
        {todos.map((todo) => (
          // Hovering starts the details' request, so a click usually shows them at once.
          <li key={todo.id} onMouseEnter={() => void api.preload(todoDetails, todo.id)}>
            <TodoItem todo={todo} onToggle={(t) => setToggled(`Marked “${t.text}” ${t.status === 'OPEN' ? 'done' : 'open'}`)} />{' '}
            <button onClick={() => setDetails(todo.id)}>Details</button>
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
