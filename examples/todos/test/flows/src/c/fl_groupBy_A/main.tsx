import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const g = Object.groupBy(q.todos({ limit: 3 }), (t) => t.status); const g2 = Object.groupBy(g.OPEN ?? [], (t) => t.author.id); return <i>{Object.values(g2).map((l) => l?.map((t) => t.text))}{g.DONE?.map((t) => t.createdAt)}</i>; }
function group<T>(items: T[], key: (t: T) => string) { return Map.groupBy(items, key); }

export function App() { return <A />; }
