import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function byId(todos: Todo[]) { return new Map(todos.map((t) => [t.id, t] as const)); }
function C() { const q = startQuery(); const m = new Map(q.todos({ limit: 2 }).map((t) => [t.id, { todo: t }])); const out: string[] = []; m.forEach((v) => out.push(v.todo.author.email ?? '')); for (const [, { todo }] of m) out.push(todo.createdAt); for (const v of m.values()) out.push(v.todo.status); return <i>{out}{Array.from(m.entries(), ([, v]) => <Tag key={v.todo.id} todo={v.todo} />)}</i>; }

export function App() { return <C />; }
