import { startQuery, type Todo } from '../../graphql';
function Q() { const q = startQuery(); const list: Todo[] = []; const ret = () => list; q.todos({ limit: 2 }).forEach((t) => ret().push(t)); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <Q />; }
