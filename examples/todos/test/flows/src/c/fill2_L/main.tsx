import { startQuery, type Todo } from '../../graphql';
function L() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 3 }).forEach((t) => list.push(t)); list.sort((a, b) => a.text.localeCompare(b.text)); return <i>{list.filter((t) => t.done).map((t) => t.createdAt)}{list.slice(0, 1).map((t) => t.status)}{list.toReversed()[0]?.author.email}</i>; }

export function App() { return <L />; }
