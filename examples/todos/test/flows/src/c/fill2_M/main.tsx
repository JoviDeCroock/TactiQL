import { startQuery, type Todo } from '../../graphql';
function M() { const q = startQuery(); const s = new Set<Todo>(); const t1 = q.todo({ id: 't1' })!; s.add(t1); return <i>{s.has(t1) && Array.from(s).map((t) => t.text)}{s.size}</i>; }

export function App() { return <M />; }
