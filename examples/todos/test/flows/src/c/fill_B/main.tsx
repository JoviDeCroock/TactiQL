import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function fill(list: Todo[], t: Todo) { list.push(t); }
function show(list: Todo[]) { return list.map((t) => t.createdAt).join(); }
function showMap(m: Map<string, Todo>) { return [...m.values()].map((t) => t.createdAt).join(); }
declare const sink: { keep(x: unknown): void };
// filled then read locally
function B() { const q = startQuery(); const m = new Map<string, Todo>(); const s = new Set<User>(); q.todos({ limit: 2 }).forEach((t) => { m.set(t.id, t); s.add(t.author); }); return <i>{m.get('t1')?.text}{[...s].map((u) => u.email)}{[...m.values()].map((t) => <Tag key={t.id} todo={t} />)}</i>; }
// nested: list of boxes, map of lists
// handed elsewhere: must be an error
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }

export function App() { return <B />; }
