import { startQuery, type Todo } from '../../graphql';
// filled then read locally
function A() { const q = startQuery(); const list: Todo[] = []; for (const t of q.todos({ limit: 2 })) { if (t.done) list.push(t); else list.unshift(t); } list.splice(0, 0, q.todo({ id: 't3' })!); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <A />; }
