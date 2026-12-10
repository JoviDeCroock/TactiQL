import { startQuery } from '../graphql';
function cell<T, K extends keyof T>(row: T, key: K) { return row[key]; }

export function Five({ k }: { k: 'id' | 'text' | 'done' | 'summary' | 'priority' }) {
  const todo = startQuery().todo;
  return cell(todo, k);
}

export function Literal() {
  const todo = startQuery().todo;
  return cell(todo, 'text');
}
