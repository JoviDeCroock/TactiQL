import { startQuery } from '../graphql';
function cell<T, K extends keyof T>(row: T, key: K) { return row[key]; }
export function App({ k }: { k: 'id' | 'text' | 'done' | 'summary' | 'priority' | 'status' }) {
  const q = startQuery();
  const todo = q.todo;
  return cell(todo, k);
}
