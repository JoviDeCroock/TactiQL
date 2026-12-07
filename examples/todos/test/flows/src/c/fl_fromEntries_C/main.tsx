import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function index<T extends { id: string }>(items: T[]) { return Object.fromEntries(items.map((i) => [i.id, i] as const)); }
function C() { const q = startQuery(); const m = new Map(q.todos({ limit: 2 }).map((t) => [t.id, t])); const o = Object.fromEntries(m); return <i>{Object.keys(o).map((k) => o[k]!.status)}{[...Object.entries(o)].map(([, t]) => t.author.homepage as unknown as string)}</i>; }

export function App() { return <C />; }
