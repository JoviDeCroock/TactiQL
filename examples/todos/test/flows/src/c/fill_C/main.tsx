import { startQuery, type Todo } from '../../graphql';
// nested: list of boxes, map of lists
function C() { const q = startQuery(); const rows: { todo: Todo }[] = []; q.todos({ limit: 2 }).forEach((todo) => rows.push({ todo })); return <i>{rows.map((r) => r.todo.createdAt)}</i>; }

export function App() { return <C />; }
