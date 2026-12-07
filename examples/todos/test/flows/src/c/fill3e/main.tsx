import { startQuery, type Todo } from '../../graphql';
const cache: Todo[] = [];
function Reader() { return <i>{cache.map((t) => t.createdAt)}</i>; }
function First() { const q = startQuery(); cache.push(...q.todos({ limit: 1 })); return <b>{cache.map((t) => t.text)}</b>; }
function Second() { const q = startQuery(); const t = q.todo({ id: 't4' }); if (t) cache.push(t); return <b>{t?.status}</b>; }
export function App() { return <div><First /><Second /><Reader /></div>; }
