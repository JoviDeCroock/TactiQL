import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
// nested
// through a helper
function entriesOf(todos: Todo[]) { return Object.entries({ first: todos[0]!, second: todos[1]! }); }
function B() { const q = startQuery(); return <i>{entriesOf(q.todos({ limit: 2 })).map(([k, t]) => k + t.createdAt)}</i>; }
// combined with another flow (rest element + fragment)

export function App() { return <B />; }
