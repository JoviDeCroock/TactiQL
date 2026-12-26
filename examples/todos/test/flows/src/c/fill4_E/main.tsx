import { startQuery, type Todo } from '../../graphql';
function E() { const q = startQuery(); const s = new Set<Todo>(); const other: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => s.add(t)); s.forEach((t) => other.push(t)); return <i>{other.map((t) => t.text)}</i>; }

export function App() { return <E />; }
