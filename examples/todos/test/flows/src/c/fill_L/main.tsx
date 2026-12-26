import { startQuery, type Todo } from '../../graphql';
function L() { const q = startQuery(); const list: Todo[] = []; list[0] = q.todo({ id: 't1' })!; return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <L />; }
