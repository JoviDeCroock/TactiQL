import { startMutation, type Todo } from './graphql';

export function TodoItem({ todo, showAuthor, comments = 2 }: { todo: Todo; showAuthor?: boolean; comments?: number }) {
  const mutation = startMutation();
  const done = todo.status === 'DONE';
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={done}
          // Shown checked at once; the server's answer replaces it when it arrives. The
          // payload has no id: the optimistic value is the path to the todo inside it.
          onChange={() => mutation.toggleTodo({ id: todo.id }, { optimistic: { todo: { id: todo.id, status: done ? 'OPEN' : 'DONE' } } })}
        />{' '}
        {done ? <s>{todo.text}</s> : todo.text}
      </label>
      {showAuthor && <em> by {todo.author.name}</em>}
      {todo.comments({ first: comments }).map((comment) => (
        <small key={comment.id}> “{comment.body}”</small>
      ))}
    </li>
  );
}
