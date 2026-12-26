import { startQuery, type Todo } from '../../graphql';
function showMap(m: Map<string, Todo>) { return [...m.values()].map((t) => t.createdAt).join(); }
function H() { const q = startQuery(); const m = new Map<string, Todo>(); for (const t of q.todos({ limit: 2 })) m.set(t.id, t); return <i>{showMap(m)}</i>; }

export function App() { return <H />; }
