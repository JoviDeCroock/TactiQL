import { todoDetails } from './details';
import { startQuery } from './graphql';

export function TodoDetails({ id }: { id: string }) {
  const todo = startQuery(todoDetails, id);
  if (!todo) return <p>This todo is gone.</p>;
  return (
    <aside>
      <h3>{todo.text}</h3>
      <p>
        By {todo.author.name}, {todo.status === 'DONE' ? 'done' : 'open'}
      </p>
      <ul>
        {todo.comments({ first: 5 }).map((comment) => (
          <li key={comment.id}>{comment.body}</li>
        ))}
      </ul>
    </aside>
  );
}
