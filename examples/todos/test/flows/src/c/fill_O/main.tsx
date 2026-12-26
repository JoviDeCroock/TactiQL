import { startQuery, type Todo } from '../../graphql';
function O() { const q = startQuery(); const list: Todo[] = []; const add = (t: Todo) => { list.push(t); }; q.todos({ limit: 2 }).forEach(add); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <O />; }
