import { useEffect, type ReactNode } from 'react';
import { startQuery, type User, type Todo } from '../../graphql';
function Generic<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) { return <ul>{items.map((item, i) => <li key={i}>{render(item)}</li>)}</ul>; }
function each<T>(items: readonly T[], fn: (item: T) => void) { for (const item of items) fn(item); }
function useSplit() { const q = startQuery(); const open: Todo[] = []; const done: Todo[] = []; for (const t of q.todos({ limit: 3 })) (t.done ? done : open).push(t); return { open, done, count: open.length }; }
declare function track(x: unknown): void;
function I() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); const renderRow = (t: Todo) => <b key={t.id}>{t.createdAt}</b>; return <i>{list.map(renderRow)}</i>; }

export function App() { return <I />; }
