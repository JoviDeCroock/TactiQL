import { useEffect, type ReactNode } from 'react';
import { startQuery, type User, type Todo } from '../../graphql';
function Generic<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) { return <ul>{items.map((item, i) => <li key={i}>{render(item)}</li>)}</ul>; }
function each<T>(items: readonly T[], fn: (item: T) => void) { for (const item of items) fn(item); }
function useSplit() { const q = startQuery(); const open: Todo[] = []; const done: Todo[] = []; for (const t of q.todos({ limit: 3 })) (t.done ? done : open).push(t); return { open, done, count: open.length }; }
declare function track(x: unknown): void;
function F() { const q = startQuery(); const list: Todo[] = []; list.push(...q.todos({ limit: 2 })); const more = list.concat(q.todos({ limit: 3 })); const all = [...list, ...more]; return <i>{more.map((t) => t.text)}{all.map((t) => t.createdAt)}{Array.from(list).map((t) => t.status)}{list.toSorted().map((t) => t.done)}</i>; }

export function App() { return <F />; }
