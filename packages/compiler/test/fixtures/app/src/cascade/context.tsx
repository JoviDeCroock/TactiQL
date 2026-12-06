import { startQuery, type Todo } from '../graphql';

const TodoContext = createContext<Todo | null>(null);

export function Provider() {
  const todo = startQuery().todo({ id: '1' });
  return <div data-value={TodoContext}>{todo?.id}</div>;
}

export function Consumer() {
  const todo = useContext(TodoContext);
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
