import { startQuery, type User, type Todo } from '../../graphql';
function K() { const q = startQuery(); const todos: Todo[] = []; const users: User[] = []; for (const r of q.search({ text: 'x' })) { if (r.__typename === 'Todo') todos.push(r); else if (r.__typename === 'User') users.push(r); } return <i>{todos.map((t) => t.text)}{users.map((u) => u.email)}</i>; }

export function App() { return <K />; }
