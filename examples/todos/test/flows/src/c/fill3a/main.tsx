import { startQuery } from '../../graphql';
import { Reader } from './Reader';
import { byId, cache, users } from './store';
export function App() {
  const q = startQuery();
  for (const t of q.todos({ limit: 2 })) { cache.push(t); byId.set(t.id, t); users.add(t.author); }
  return <div>{cache.map((t) => t.text)}<Reader /></div>;
}
