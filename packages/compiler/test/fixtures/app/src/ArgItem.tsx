import type { Todo } from './graphql';

// Fragment arguments: `comments` is a value argument with a default, `showAuthor` a
// guard, and `compact` a negative guard.
export function ArgItem({
  todo,
  showAuthor,
  compact,
  comments = 3,
}: {
  todo: Todo;
  showAuthor?: boolean;
  compact?: boolean;
  comments?: number;
}) {
  return (
    <li>
      {todo.text}
      {showAuthor && todo.author?.name}
      {compact ? null : todo.done}
      {todo.comments({ first: comments }).map((comment) => comment.body)}
    </li>
  );
}
