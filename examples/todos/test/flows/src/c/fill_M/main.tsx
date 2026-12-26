import { startQuery, type Todo } from '../../graphql';
function M() { const q = startQuery(); const list: Todo[] = []; list.push(...q.todos({ limit: 2 })); const [first, ...rest] = list; return <i>{first?.text}{rest.map((t) => t.createdAt)}{list.at(-1)?.status}{list.find((t) => t.done)?.author.email}</i>; }

export function App() { return <M />; }
