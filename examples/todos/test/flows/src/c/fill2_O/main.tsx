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
function O() { const q = startQuery(); const acc: { open: Todo[]; done: Todo[] } = { open: [], done: [] }; for (const t of q.todos({ limit: 3 })) (t.done ? acc.done : acc.open).push(t); return <i>{acc.open.map((t) => t.text)}</i>; }

export function App() { return <O />; }
