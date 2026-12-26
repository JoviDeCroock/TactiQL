import { startQuery, type Todo } from '../../graphql';
function G() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); const out: string[] = []; for (const [i, t] of list.entries()) out.push(i + t.text); list.forEach((t) => out.push(t.createdAt)); return <i>{out}{list.some((t) => t.done) ? list.reduce((n, t) => n + t.tags.length, 0) : 0}</i>; }

export function App() { return <G />; }
