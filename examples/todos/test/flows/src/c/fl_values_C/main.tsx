import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function valuesOf<T>(o: Record<string, T>) { return Object.values(o); }
function C() { const q = startQuery(); const groups = Object.groupBy(q.todos({ limit: 3 }), (t) => t.status); return <i>{Object.values(groups).flatMap((g) => g ?? []).map((t) => <Tag key={t.id} todo={t} />)}{Object.values(groups).map((g) => g?.[0]?.author.joined)}</i>; }

export function App() { return <C />; }
