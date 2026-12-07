import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function valuesOf<T>(o: Record<string, T>) { return Object.values(o); }
function B() { const q = startQuery(); const todos = q.todos({ limit: 2 }); return <i>{valuesOf({ a: todos[0]!, b: todos[1]! }).map((t) => t.createdAt)}</i>; }

export function App() { return <B />; }
