import { startMutation, type Todo } from './graphql';

export function TodoItem({ todo, showAuthor, comments = 2 }: { todo: Todo; showAuthor?: boolean; comments?: number }) {
  const mutation = startMutation();
  const done = todo.status === 'DONE';
  return (
    <li>
      <label>
        <input type="checkbox" checked={done} onChange={() => mutation.toggleTodo({ id: todo.id })} />{' '}
        {done ? <s>{todo.text}</s> : todo.text}
      </label>
      {showAuthor && <em> by {todo.author.name}</em>}
      {todo.comments({ first: comments }).map((comment) => (
        <small key={comment.id}> “{comment.body}”</small>
      ))}
    </li>
  );
}
