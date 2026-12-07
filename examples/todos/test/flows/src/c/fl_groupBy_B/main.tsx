import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function group<T>(items: T[], key: (t: T) => string) { return Map.groupBy(items, key); }
function B() { const q = startQuery(); const g = group(q.todos({ limit: 3 }), (t) => t.status); return <i>{g.get('OPEN')?.map((t) => t.text)}{[...g.values()].flat().map((t) => t.createdAt)}</i>; }

export function App() { return <B />; }
