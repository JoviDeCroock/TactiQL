import type { Todo } from '../graphql';

export function Consumer() {
  const [todo] = useState<Todo | null>(null);
  if (!todo) return null;
  return (
    <div>
      <h1>{todo.text}</h1>
      <input type="checkbox" checked={todo.done} />
      <span>{todo.author.name}</span>
      {todo.comments({ first: 2 }).map((comment) => <p>{comment.body}</p>)}
    </div>
  );
}
