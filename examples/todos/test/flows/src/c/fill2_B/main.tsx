import { startQuery, type Todo } from '../../graphql';
const cache: Todo[] = [];
function B() { const q = startQuery(); cache.push(...q.todos({ limit: 1 })); return <i>{cache.map((t) => t.text)}</i>; }

export function App() { return <B />; }
