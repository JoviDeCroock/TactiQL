import { startQuery, type Todo } from '../../graphql';
function F() { const q = startQuery(); const list: Todo[] = []; list.push(...q.todos({ limit: 2 })); const more = list.concat(q.todos({ limit: 3 })); const all = [...list, ...more]; return <i>{more.map((t) => t.text)}{all.map((t) => t.createdAt)}{Array.from(list).map((t) => t.status)}{list.toSorted().map((t) => t.done)}</i>; }

export function App() { return <F />; }
