import { startQuery, type Todo } from '../../graphql';
function P() { const q = startQuery(); const m: Record<string, Todo> = {}; for (const t of q.todos({ limit: 2 })) m[t.id] = t; return <i>{Object.values(m).map((t) => t.text)}</i>; }

export function App() { return <P />; }
