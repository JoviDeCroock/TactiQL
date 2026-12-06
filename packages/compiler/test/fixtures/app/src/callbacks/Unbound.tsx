import type { Todo } from '../graphql';

// Nothing in the project passes onSelect: its callers out of sight get what the fragment selects.
export function Unbound({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  return <li onClick={() => onSelect(todo)}>{todo.text}</li>;
}
