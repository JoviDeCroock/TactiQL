import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function fill(list: Todo[], t: Todo) { list.push(t); }
function show(list: Todo[]) { return list.map((t) => t.createdAt).join(); }
function showMap(m: Map<string, Todo>) { return [...m.values()].map((t) => t.createdAt).join(); }
declare const sink: { keep(x: unknown): void };
// filled then read locally
function A() { const q = startQuery(); const list: Todo[] = []; for (const t of q.todos({ limit: 2 })) { if (t.done) list.push(t); else list.unshift(t); } list.splice(0, 0, q.todo({ id: 't3' })!); return <i>{list.map((t) => t.text)}</i>; }
// nested: list of boxes, map of lists
// handed elsewhere: must be an error
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }

export function App() { return <A />; }
