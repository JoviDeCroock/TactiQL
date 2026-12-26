import { startQuery, type Todo } from '../../graphql';
function open(todos: readonly Todo[]) { const out: Todo[] = []; for (const t of todos) if (!t.done) out.push(t); return out; }
function G() { const q = startQuery(); return <i>{open(q.todos({ limit: 3 })).map((t) => t.text)}</i>; }

export function App() { return <G />; }
