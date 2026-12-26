import { startQuery, type Todo } from '../../graphql';
function Child({ todos }: { todos: Todo[] }) { const mine: Todo[] = []; mine.push(...todos); return <i>{mine.map((t) => t.createdAt)}</i>; }
function I() { const q = startQuery(); return <Child todos={q.todos({ limit: 2 })} />; }

export function App() { return <I />; }
