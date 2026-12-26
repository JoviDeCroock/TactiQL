import { startQuery, type Todo } from '../../graphql';
function Q() { const q = startQuery(); const list: Todo[] = []; const todos = q.todos({ limit: 2 }); for (let i = 0; i < todos.length; i++) list[list.length] = todos[i]!; return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <Q />; }
