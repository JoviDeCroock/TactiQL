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
function M() { const q = startQuery(); const list: Todo[] = []; list.push(...q.todos({ limit: 2 })); const [first, ...rest] = list; return <i>{first?.text}{rest.map((t) => t.createdAt)}{list.at(-1)?.status}{list.find((t) => t.done)?.author.email}</i>; }

export function App() { return <M />; }
