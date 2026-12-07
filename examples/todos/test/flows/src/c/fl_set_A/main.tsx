import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const s = new Set([new Set(q.todos({ limit: 1 }))]); return <i>{[...s].flatMap((inner) => [...inner]).map((t) => t.text)}</i>; }
function uniq<T>(items: T[]) { return new Set(items); }

export function App() { return <A />; }
