import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function fill(list: Todo[], t: Todo) { list.push(t); }
function show(list: Todo[]) { return list.map((t) => t.createdAt).join(); }
function showMap(m: Map<string, Todo>) { return [...m.values()].map((t) => t.createdAt).join(); }
declare const sink: { keep(x: unknown): void };
// filled then read locally
// nested: list of boxes, map of lists
// handed elsewhere: must be an error
function I() { const q = startQuery(); const list: Todo[] = []; const holder = { list }; q.todos({ limit: 2 }).forEach((t) => holder.list.push(t)); return <i>{list.map((t) => t.text)}</i>; }
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }

export function App() { return <I />; }
