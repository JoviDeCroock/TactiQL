import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
// nested
function A() { const q = startQuery(); const [t] = q.todos({ limit: 2 }); const rows = Object.entries({ a: { inner: { todo: t! } } }); return <i>{rows.map(([k, v]) => k + v.inner.todo.text)}</i>; }
// through a helper
function entriesOf(todos: Todo[]) { return Object.entries({ first: todos[0]!, second: todos[1]! }); }
// combined with another flow (rest element + fragment)

export function App() { return <A />; }
