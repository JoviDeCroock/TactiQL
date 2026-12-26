import { startQuery, type User, type Todo } from '../../graphql';
function N() { const q = startQuery(); const wm = new WeakMap<Todo, User>(); const t = q.todo({ id: 't1' })!; wm.set(t, t.author); return <i>{wm.get(t)?.email}</i>; }

export function App() { return <N />; }
