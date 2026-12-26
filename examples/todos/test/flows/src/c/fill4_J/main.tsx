import { startQuery, type User, type Todo } from '../../graphql';
function J() { const q = startQuery(); const byAuthor = new Map<User, Todo[]>(); for (const t of q.todos({ limit: 3 })) byAuthor.set(t.author, [t]); return <i>{[...byAuthor].map(([u, ts]) => u.email + ts.map((t) => t.text).join())}</i>; }

export function App() { return <J />; }
