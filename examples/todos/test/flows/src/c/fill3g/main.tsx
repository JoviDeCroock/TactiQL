import { startQuery, type Todo, type User } from '../../graphql';
const seen = new Map<string, User>();
function Reader() { return <i>{[...seen.values()].map((u) => u.email)}{seen.get('u1')?.joined}</i>; }
function First() { const q = startQuery(); seen.set('me', q.viewer); return <b>{q.viewer.name}</b>; }
function Second() { const q = startQuery(); q.todos({ limit: 2 }).forEach((t) => seen.set(t.author.id, t.author)); return null; }
export function App() { return <div><First /><Second /><Reader /></div>; }
