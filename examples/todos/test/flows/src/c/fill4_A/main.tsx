import { type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';
function Generic<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) { return <ul>{items.map((item, i) => <li key={i}>{render(item)}</li>)}</ul>; }
function A() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); return <Generic items={list} render={(t) => t.createdAt} />; }

export function App() { return <A />; }
