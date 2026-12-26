import { createContext, useContext } from 'react';
import { startQuery, type Todo } from '../../graphql';
const Ctx = createContext<Todo[] | null>(null);
function Reader() { return <i>{useContext(Ctx)?.map((t) => t.createdAt)}</i>; }
function E() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); return <Ctx value={list}><Reader /></Ctx>; }

export function App() { return <E />; }
