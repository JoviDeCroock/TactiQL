import { useContext } from 'react';
import { todoDetails } from './details';
import { startQuery } from './graphql';
import { ViewerContext } from './viewer';

export function TodoDetails({ id }: { id: string }) {
  const todo = startQuery(todoDetails, id);
  const viewer = useContext(ViewerContext);
  if (!todo) return <p>This todo is gone.</p>;
  return (
    <aside>
      <h3>{todo.text}</h3>
      <p>
        By {todo.author.id === viewer?.id ? 'you' : todo.author.name}, {todo.status === 'DONE' ? 'done' : 'open'}
      </p>
      <ul>
        {todo.comments({ first: 5 }).map((comment) => (
          <li key={comment.id}>{comment.body}</li>
        ))}
      </ul>
    </aside>
  );
}
