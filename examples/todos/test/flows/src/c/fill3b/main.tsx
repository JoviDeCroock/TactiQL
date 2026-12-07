import { startQuery, type Todo } from '../../graphql';
const cache: Todo[] = [];
function Reader() { return <i>{cache.map((t) => t.createdAt)}</i>; }
function later() { return cache[0]?.author.email; }
export function App() {
  const q = startQuery();
  cache.push(...q.todos({ limit: 2 }));
  return <div>{cache.map((t) => t.text)}<Reader />{later()}</div>;
}
