import { startQuery, type Todo } from '../../graphql';
function useSplit() { const q = startQuery(); const open: Todo[] = []; const done: Todo[] = []; for (const t of q.todos({ limit: 3 })) (t.done ? done : open).push(t); return { open, done, count: open.length }; }
function B() { const data = useSplit(); return <i>{data.open.map((t) => t.text)}{data.done[0]?.createdAt}{data.count}</i>; }

export function App() { return <B />; }
