import { createContext, useContext, useMemo } from 'react';
import { startQuery, type User, type Todo, type Product, type Comment, type SearchResult } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function useViewer() { return startQuery().viewer; }
function open(todos: readonly Todo[]) { const out: Todo[] = []; for (const t of todos) if (!t.done) out.push(t); return out; }
function useOpen() { const q = startQuery(); const list: Todo[] = []; for (const t of q.todos({ limit: 3 })) if (!t.done) list.push(t); return list; }
const cache: Todo[] = [];
const Ctx = createContext<Todo[] | null>(null);
function Reader() { return <i>{useContext(Ctx)?.map((t) => t.createdAt)}</i>; }
function Child({ todos }: { todos: Todo[] }) { const mine: Todo[] = []; mine.push(...todos); return <i>{mine.map((t) => t.createdAt)}</i>; }
function J({ show = true }: { show?: boolean }) { const q = startQuery(); const list: User[] = []; if (show) list.push(q.viewer); return <i>{list[0]?.email}</i>; }
function R() { const q = startQuery(); const m = new Map<string, Todo>(); q.todos({ limit: 2 }).forEach((t) => m.set(t.id, t)); const copy = new Map(m); const arr = Array.from(m.values()); return <i>{copy.get('t1')?.text}{arr.map((t) => t.createdAt)}{[...m.entries()].map(([k, t]) => k + t.status)}</i>; }

export function App() { return <R />; }
