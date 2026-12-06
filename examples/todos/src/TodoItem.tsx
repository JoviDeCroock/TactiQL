import { memo } from 'react';
import type { Todo, User } from './graphql';

function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: 24 })} alt={user.name} width={24} height={24} />;
}

export const TodoItem = memo(function TodoItem({ todo }: { todo: Todo }) {
  return (
    <span>
      <Avatar user={todo.author} /> {todo.status === 'DONE' ? <s>{todo.text}</s> : todo.text}
    </span>
  );
});
