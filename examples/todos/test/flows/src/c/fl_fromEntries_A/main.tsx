import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const o = Object.fromEntries([['a', { deep: [q.viewer] }]]); return <i>{o.a!.deep[0]!.email}</i>; }
function index<T extends { id: string }>(items: T[]) { return Object.fromEntries(items.map((i) => [i.id, i] as const)); }

export function App() { return <A />; }
