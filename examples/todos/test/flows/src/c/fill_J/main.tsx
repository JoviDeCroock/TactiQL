import { startQuery, type Todo } from '../../graphql';
function J() { const q = startQuery(); const s = new Set<Todo>(); q.todos({ limit: 2 }).forEach((t) => s.add(t)); return <List items={[...s]} />; }
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }

export function App() { return <J />; }
