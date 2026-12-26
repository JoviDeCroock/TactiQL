import { startQuery, type User, type Todo } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
// filled then read locally
function B() { const q = startQuery(); const m = new Map<string, Todo>(); const s = new Set<User>(); q.todos({ limit: 2 }).forEach((t) => { m.set(t.id, t); s.add(t.author); }); return <i>{m.get('t1')?.text}{[...s].map((u) => u.email)}{[...m.values()].map((t) => <Tag key={t.id} todo={t} />)}</i>; }

export function App() { return <B />; }
