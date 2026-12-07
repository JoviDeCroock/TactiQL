import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function byId(todos: Todo[]) { return new Map(todos.map((t) => [t.id, t] as const)); }
function B() { const q = startQuery(); const m = byId(q.todos({ limit: 2 })); return <i>{m.get('t1')?.createdAt}{[...m.values()].map((t) => t.status)}{[...m].map(([, t]) => t.text)}</i>; }

export function App() { return <B />; }
