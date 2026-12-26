import { startQuery, type Todo } from '../../graphql';
function each<T>(items: readonly T[], fn: (item: T) => void) { for (const item of items) fn(item); }
function D() { const q = startQuery(); const list: Todo[] = []; each(q.todos({ limit: 2 }), (t) => list.push(t)); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <D />; }
