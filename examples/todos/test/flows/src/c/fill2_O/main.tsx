import { startQuery, type Todo } from '../../graphql';
function O() { const q = startQuery(); const acc: { open: Todo[]; done: Todo[] } = { open: [], done: [] }; for (const t of q.todos({ limit: 3 })) (t.done ? acc.done : acc.open).push(t); return <i>{acc.open.map((t) => t.text)}</i>; }

export function App() { return <O />; }
