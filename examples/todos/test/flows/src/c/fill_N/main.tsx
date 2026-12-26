import { startQuery, type Todo } from '../../graphql';
function N() { const q = startQuery(); let list: Todo[] = []; list = list.concat(q.todos({ limit: 2 })); list = [...list, q.todo({ id: 't3' })!]; return <i>{list.map((t) => t.text)}</i>; }

export function App() { return <N />; }
