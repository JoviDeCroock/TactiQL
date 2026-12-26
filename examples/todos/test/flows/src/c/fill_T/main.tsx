import { startQuery, type Todo } from '../../graphql';
function T() { const q = startQuery(); const a: Todo[] = []; const b: Todo[] = []; a.push(q.todo({ id: 't1' })!); b.push(q.todo({ id: 't2' })!); const both = [a, b]; return <i>{both.flat().map((t) => t.text)}{a.map((t) => t.createdAt)}</i>; }

export function App() { return <T />; }
