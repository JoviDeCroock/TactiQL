import type { Todo, User } from './graphql';

function Author({ user }: { user: User }) {
  return <span>{user.name}</span>;
}

export const TodoItem = memo(({ todo, compact }: { todo: Todo; compact?: boolean }) => {
  const { text, done } = todo;
  return (
    <li>
      {done ? '✓' : ' '} {text}
      {todo.author && <Author user={todo.author} />}
    </li>
  );
});
