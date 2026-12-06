import { memo } from 'react';
import { startMutation, type Todo, type User } from './graphql';

function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: 24 })} alt={user.name} width={24} height={24} />;
}

export const TodoItem = memo(function TodoItem({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const done = todo.status === 'DONE';
  return (
    <label>
      <input type="checkbox" checked={done} onChange={() => mutation.toggleTodo({ id: todo.id })} />{' '}
      <Avatar user={todo.author} /> {done ? <s>{todo.text}</s> : todo.text}
    </label>
  );
});
