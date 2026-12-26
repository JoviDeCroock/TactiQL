import { useState } from 'preact/hooks';
import { refetch, startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit, detailed }: { limit: number; detailed: boolean }) {
  const query = startQuery();
  const [failed, setFailed] = useState(false);
  const todos = query.todos({ limit });

  return (
    <section>
      <p>
        Signed in as {query.viewer.name}, {todos.length} todos{' '}
        <button onClick={() => void refetch(query).then(() => setFailed(false), () => setFailed(true))}>Refresh</button>{failed && ' Could not refresh.'}
      </p>
      <ul>
        {todos.map((todo) => (
          // `showAuthor` and `comments` are arguments of TodoItem's fragment: the
          // author is only fetched when `detailed` is on, and one comment at most.
          <TodoItem key={todo.id} todo={todo} showAuthor={detailed} comments={detailed ? 1 : 0} />
        ))}
      </ul>
    </section>
  );
}
