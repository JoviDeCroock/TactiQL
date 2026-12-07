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
function K() { const q = startQuery(); const todos: Todo[] = []; const users: User[] = []; for (const r of q.search({ text: 'x' })) { if (r.__typename === 'Todo') todos.push(r); else if (r.__typename === 'User') users.push(r); } return <i>{todos.map((t) => t.text)}{users.map((u) => u.email)}</i>; }

export function App() { return <K />; }
