import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const m = { u: { v: q.viewer } }; return <i>{Object.values(Object.values(m)[0]!).map((u) => u.email)}</i>; }
function valuesOf<T>(o: Record<string, T>) { return Object.values(o); }

export function App() { return <A />; }
