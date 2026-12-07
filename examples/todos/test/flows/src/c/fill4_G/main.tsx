import { useEffect, type ReactNode } from 'react';
import { startQuery, type User, type Todo } from '../../graphql';
function Generic<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) { return <ul>{items.map((item, i) => <li key={i}>{render(item)}</li>)}</ul>; }
function each<T>(items: readonly T[], fn: (item: T) => void) { for (const item of items) fn(item); }
function useSplit() { const q = startQuery(); const open: Todo[] = []; const done: Todo[] = []; for (const t of q.todos({ limit: 3 })) (t.done ? done : open).push(t); return { open, done, count: open.length }; }
declare function track(x: unknown): void;
function G() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); const out: string[] = []; for (const [i, t] of list.entries()) out.push(i + t.text); list.forEach((t) => out.push(t.createdAt)); return <i>{out}{list.some((t) => t.done) ? list.reduce((n, t) => n + t.tags.length, 0) : 0}</i>; }

export function App() { return <G />; }
