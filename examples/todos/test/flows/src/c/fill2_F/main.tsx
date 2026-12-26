import { startQuery, type Todo } from '../../graphql';
function useOpen() { const q = startQuery(); const list: Todo[] = []; for (const t of q.todos({ limit: 3 })) if (!t.done) list.push(t); return list; }
function F() { return <i>{useOpen().map((t) => t.text)}</i>; }

export function App() { return <F />; }
