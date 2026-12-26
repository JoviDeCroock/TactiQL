import { startQuery, type Todo } from '../../graphql';
function G() { const q = startQuery(); const list: Todo[] = []; const other = list; other.push(q.todo({ id: 't1' })!); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <G />; }
