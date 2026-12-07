import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function copy<T>(x: T): T { return structuredClone(x); }
function B() { const q = startQuery(); return <i>{copy(q.viewer).email}</i>; }

export function App() { return <B />; }
