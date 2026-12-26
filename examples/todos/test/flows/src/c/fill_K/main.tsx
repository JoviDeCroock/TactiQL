import { startQuery, type Todo } from '../../graphql';
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }
function K() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); return <List items={list} />; }

export function App() { return <K />; }
