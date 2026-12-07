import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function boxes(todos: Todo[]) { return todos.flatMap((todo) => [{ todo }, { todo: todo }]); }
function B() { const q = startQuery(); return <i>{boxes(q.todos({ limit: 1 })).map((b) => b.todo.createdAt)}</i>; }

export function App() { return <B />; }
