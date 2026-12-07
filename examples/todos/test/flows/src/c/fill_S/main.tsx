import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function fill(list: Todo[], t: Todo) { list.push(t); }
function show(list: Todo[]) { return list.map((t) => t.createdAt).join(); }
function showMap(m: Map<string, Todo>) { return [...m.values()].map((t) => t.createdAt).join(); }
declare const sink: { keep(x: unknown): void };
// filled then read locally
// nested: list of boxes, map of lists
// handed elsewhere: must be an error
function List({ items }: { items: Todo[] }) { return <i>{items.map((t) => t.createdAt)}</i>; }
function S() { const q = startQuery(); const list: (Todo | User)[] = []; list.push(q.viewer); q.todos({ limit: 1 }).forEach((t) => list.push(t)); return <i>{list.map((x) => (x.__typename === 'Todo' ? x.text : x.email))}</i>; }

export function App() { return <S />; }
