import { useMemo } from 'react';
import { startQuery, type Todo } from '../../graphql';
function C() { const q = startQuery(); const todos = q.todos({ limit: 2 }); const list = useMemo(() => { const l: Todo[] = []; todos.forEach((t) => l.push(t)); return l; }, [todos]); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <C />; }
