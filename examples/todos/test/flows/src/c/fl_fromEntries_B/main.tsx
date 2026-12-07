import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function index<T extends { id: string }>(items: T[]) { return Object.fromEntries(items.map((i) => [i.id, i] as const)); }
function B() { const q = startQuery(); const o = index(q.todos({ limit: 2 })); return <i>{o.t1?.createdAt}{o['t2']?.text}</i>; }

export function App() { return <B />; }
