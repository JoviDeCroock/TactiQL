import { startQuery, type User, type Todo, type Product, type Comment } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
const box = <T,>(x: T) => ({ x });
function wrap(todo: Todo) { return { todo, extra: 1 }; }
function A() { const q = startQuery(); const rows = Array.from(q.todos({ limit: 2 }), (todo) => ({ row: { todo } })); return <i>{rows.map((r) => r.row.todo.text)}</i>; }
function boxes(todos: Todo[]) { return todos.flatMap((todo) => [{ todo }, { todo: todo }]); }

export function App() { return <A />; }
