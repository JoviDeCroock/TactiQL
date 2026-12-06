import { refetch, startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList({ limit, showComments }: { limit: number; showComments: boolean }) {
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
          <li key={todo.id}>
            <TodoItem todo={todo} />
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
    </section>
  );
}
