import { refetch, startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit, detailed }: { limit: number; detailed: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit });

  return (
    <section>
      <p>
        Signed in as {query.viewer.name}, {todos.length} todos{' '}
        <button onClick={() => refetch(query)}>Refresh</button>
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
