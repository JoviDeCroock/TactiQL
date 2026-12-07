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
function L() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 3 }).forEach((t) => list.push(t)); list.sort((a, b) => a.text.localeCompare(b.text)); return <i>{list.filter((t) => t.done).map((t) => t.createdAt)}{list.slice(0, 1).map((t) => t.status)}{list.toReversed()[0]?.author.email}</i>; }

export function App() { return <L />; }
