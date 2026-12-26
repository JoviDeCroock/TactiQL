import { startQuery, type Todo } from '../../graphql';
// nested: list of boxes, map of lists
function D() { const q = startQuery(); const m = new Map<string, Todo[]>(); for (const t of q.todos({ limit: 2 })) { const l = m.get(t.status) ?? []; l.push(t); m.set(t.status, l); } return <i>{[...m.values()].flat().map((t) => t.createdAt)}</i>; }

export function App() { return <D />; }
