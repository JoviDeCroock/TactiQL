import { startQuery, type Todo } from '../../graphql';
function show(list: Todo[]) { return list.map((t) => t.createdAt).join(); }
function E() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); return <i>{show(list)}</i>; }

export function App() { return <E />; }
