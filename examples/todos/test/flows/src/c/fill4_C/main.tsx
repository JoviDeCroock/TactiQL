import { startQuery, type Todo } from '../../graphql';
function C() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); return <i>{structuredClone(list).map((t) => t.text)}{Object.values(list).map((t) => t.createdAt)}{Object.entries(list).map(([, t]) => t.status)}</i>; }

export function App() { return <C />; }
