import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function fill(list: Todo[], t: Todo) { list.push(t); }
function show(list: Todo[]) { return list.map((t) => t.createdAt).join(); }
function showMap(m: Map<string, Todo>) { return [...m.values()].map((t) => t.createdAt).join(); }
declare const sink: { keep(x: unknown): void };
// filled then read locally
// nested: list of boxes, map of lists
function D() { const q = startQuery(); const m = new Map<string, Todo[]>(); for (const t of q.todos({ limit: 2 })) { const l = m.get(t.status) ?? []; l.push(t); m.set(t.status, l); } return <i>{[...m.values()].flat().map((t) => t.createdAt)}</i>; }
// handed elsewhere: must be an error
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }

export function App() { return <D />; }
