import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function uniq<T>(items: T[]) { return new Set(items); }
function B() { const q = startQuery(); const s = uniq(q.todos({ limit: 2 }).map((t) => t.author)); return <i>{Array.from(s).map((u) => u.email)}{[...s.values()].map((u) => u.joined)}</i>; }

export function App() { return <B />; }
