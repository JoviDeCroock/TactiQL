import { useEffect } from 'react';
import { startQuery, type User } from '../../graphql';
declare function track(x: unknown): void;
function H() { const q = startQuery(); const users: User[] = []; q.todos({ limit: 2 }).forEach((t) => users.push(t.author)); useEffect(() => { track(users.map((u) => u.joined)); }); return <i>{users.map((u) => u.email)}</i>; }

export function App() { return <H />; }
