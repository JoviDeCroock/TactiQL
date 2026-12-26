import { startQuery, type Todo } from '../../graphql';
function I() { const q = startQuery(); const list: Todo[] = []; const holder = { list }; q.todos({ limit: 2 }).forEach((t) => holder.list.push(t)); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <I />; }
