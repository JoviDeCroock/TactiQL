import { startQuery, type Todo } from '../../graphql';
function fill(list: Todo[], t: Todo) { list.push(t); }
function F() { const q = startQuery(); const list: Todo[] = []; fill(list, q.todo({ id: 't1' })!); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <F />; }
