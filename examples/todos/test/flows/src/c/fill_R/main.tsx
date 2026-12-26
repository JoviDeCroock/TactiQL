import { startQuery, type Todo } from '../../graphql';
function R() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => Array.prototype.push.call(list, t)); return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <R />; }
