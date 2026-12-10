import { errorsOf, startQuery } from './graphql';

/**
 * Who wrote the latest todos, and what each is doing. A status comes from a presence service
 * that can be down: with `partial: true` the list shows with what loaded, the failed status is
 * null, and `errorsOf(query)` says which (by field names: `todos.1.author.status`).
 */
export function Team() {
  const query = startQuery({ partial: true });
  const authors = new Map(query.todos({ limit: 5 }).map((todo) => [todo.author.id, todo.author]));
  const errors = errorsOf(query);
  return (
    <aside>
      <ul>
        {[...authors.values()].map((author) => (
          <li key={author.id}>
            {author.name}: {author.status ?? 'status unknown'}
          </li>
        ))}
      </ul>
      {errors.length > 0 && <p role="status">Could not load {errors.map((error) => error.path?.join('.')).join(', ')}</p>}
    </aside>
  );
}
