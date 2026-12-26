import { startQuery, type User } from '../../graphql';
function D() { const q = startQuery(); const list: User[] = []; q.todos({ limit: 2 }).forEach((t) => { list.push(t.author); if (t.assignee) list.push(t.assignee); }); return <i>{list.map((u) => u.email)}{list[0]?.joined}</i>; }

export function App() { return <D />; }
