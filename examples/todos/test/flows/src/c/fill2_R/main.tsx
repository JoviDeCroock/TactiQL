import { startQuery, type Todo } from '../../graphql';
function R() { const q = startQuery(); const m = new Map<string, Todo>(); q.todos({ limit: 2 }).forEach((t) => m.set(t.id, t)); const copy = new Map(m); const arr = Array.from(m.values()); return <i>{copy.get('t1')?.text}{arr.map((t) => t.createdAt)}{[...m.entries()].map(([k, t]) => k + t.status)}</i>; }

export function App() { return <R />; }
