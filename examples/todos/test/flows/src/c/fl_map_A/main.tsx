import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const m = new Map([['k', new Map([['j', q.viewer]])]]); return <i>{m.get('k')?.get('j')?.email}</i>; }
function byId(todos: Todo[]) { return new Map(todos.map((t) => [t.id, t] as const)); }

export function App() { return <A />; }
