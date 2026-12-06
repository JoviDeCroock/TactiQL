import type { Todo } from '../graphql';

export function Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  return <li onClick={() => onSelect(todo)}>{todo.text}</li>;
}
