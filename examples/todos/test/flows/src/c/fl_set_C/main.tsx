import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function uniq<T>(items: T[]) { return new Set(items); }
function C() { const q = startQuery(); const s = new Set(q.todos({ limit: 2 })); const out: string[] = []; for (const t of s) out.push(t.createdAt); s.forEach((t) => out.push(t.status)); return <i>{out}{Array.from(s, (t) => <Tag key={t.id} todo={t} />)}{[...s.keys()].map((t) => t.text)}{[...s.entries()].map(([t]) => t.done)}</i>; }

export function App() { return <C />; }
