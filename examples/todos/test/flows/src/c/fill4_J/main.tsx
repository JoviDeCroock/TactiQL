import { useEffect, type ReactNode } from 'react';
import { startQuery, type User, type Todo } from '../../graphql';
function Generic<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) { return <ul>{items.map((item, i) => <li key={i}>{render(item)}</li>)}</ul>; }
function each<T>(items: readonly T[], fn: (item: T) => void) { for (const item of items) fn(item); }
function useSplit() { const q = startQuery(); const open: Todo[] = []; const done: Todo[] = []; for (const t of q.todos({ limit: 3 })) (t.done ? done : open).push(t); return { open, done, count: open.length }; }
declare function track(x: unknown): void;
function J() { const q = startQuery(); const byAuthor = new Map<User, Todo[]>(); for (const t of q.todos({ limit: 3 })) byAuthor.set(t.author, [t]); return <i>{[...byAuthor].map(([u, ts]) => u.email + ts.map((t) => t.text).join())}</i>; }

export function App() { return <J />; }
