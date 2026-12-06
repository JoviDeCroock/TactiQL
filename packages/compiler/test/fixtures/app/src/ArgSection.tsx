import type { Todo } from './graphql';
import { ArgItem } from './ArgItem';

// Passes its own props on: they become arguments of this fragment too.
export function ArgSection({ todos, expanded, first = 2 }: { todos: readonly Todo[]; expanded?: boolean; first?: number }) {
  return todos.map((todo) => <ArgItem key={todo.id} todo={todo} showAuthor={expanded} comments={first} />);
}
