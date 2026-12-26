import { startQuery, type Todo } from '../../graphql';
function S() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); const [a] = [...list]; const b = list.at(0); const c = list.pop(); const d = list.shift(); return <i>{a?.text}{b?.createdAt}{c?.status}{d?.author.email}</i>; }

export function App() { return <S />; }
