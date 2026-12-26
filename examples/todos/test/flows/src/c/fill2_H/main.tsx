import { startQuery, type Todo } from '../../graphql';
function H() { const q = startQuery(); const pairs: [string, Todo][] = []; q.todos({ limit: 2 }).forEach((t) => pairs.push([t.id, t])); return <i>{new Map(pairs).get('t1')?.text}{pairs.map(([, t]) => t.createdAt)}</i>; }

export function App() { return <H />; }
