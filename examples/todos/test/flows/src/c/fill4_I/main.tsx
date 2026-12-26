import { startQuery, type Todo } from '../../graphql';
function I() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); const renderRow = (t: Todo) => <b key={t.id}>{t.createdAt}</b>; return <i>{list.map(renderRow)}</i>; }

export function App() { return <I />; }
