import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const c = structuredClone({ a: { list: q.todos({ limit: 1 }) } }); return <i>{c.a.list[0]!.text}</i>; }
function copy<T>(x: T): T { return structuredClone(x); }

export function App() { return <A />; }
