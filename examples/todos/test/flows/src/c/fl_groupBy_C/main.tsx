import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function group<T>(items: T[], key: (t: T) => string) { return Map.groupBy(items, key); }
function C() { const q = startQuery(); const g = Map.groupBy(q.todos({ limit: 3 }).map((t) => ({ t, n: 1 })), (b) => b.t.author); return <i>{[...g].map(([author, items]) => <span key={author.id}>{author.email}{items.map(({ t }) => <Tag key={t.id} todo={t} />)}</span>)}</i>; }

export function App() { return <C />; }
