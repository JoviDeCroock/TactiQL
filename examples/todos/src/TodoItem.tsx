import { memo, useContext } from 'react';
import { startMutation, type Todo, type User } from './graphql';
import { ViewerContext } from './viewer';

function Avatar({ user }: { user: User }) {
  return <img src={user.avatar({ size: 24 })} alt={user.name} width={24} height={24} />;
}

// onToggle gets the todo itself: what the function passed for it reads is fetched with
// the todo, where this component is rendered.
export const TodoItem = memo(function TodoItem({ todo, onToggle }: { todo: Todo; onToggle?: (todo: Todo) => void }) {
  const mutation = startMutation();
  const viewer = useContext(ViewerContext);
  const done = todo.status === 'DONE';
  return (
    <label>
      <input
        type="checkbox"
        checked={done}
        onChange={() => {
          // Shown checked at once; the server's answer replaces it when it arrives. A value
          // between two literals: each arm is checked alone, and the one the call has shows.
          mutation.toggleTodo({ id: todo.id }, { optimistic: done ? { id: todo.id, status: 'OPEN' } : { id: todo.id, status: 'DONE' } });
          onToggle?.(todo);
        }}
      />{' '}
      <Avatar user={todo.author} /> {done ? <s>{todo.text}</s> : todo.text}
      {todo.author.id === viewer?.id && ' (yours)'}
    </label>
  );
});
