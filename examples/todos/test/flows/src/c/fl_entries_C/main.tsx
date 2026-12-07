import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
// nested
// through a helper
function entriesOf(todos: Todo[]) { return Object.entries({ first: todos[0]!, second: todos[1]! }); }
// combined with another flow (rest element + fragment)
function C() { const q = startQuery(); const todos = q.todos({ limit: 2 }); const byId = Object.fromEntries(todos.map((t) => [t.id, t])); return <i>{Object.entries(byId).map(([id, { status, ...rest }]) => <span key={id}>{status}{rest.author.email}<Tag todo={rest as Todo} /></span>)}</i>; }

export function App() { return <C />; }
