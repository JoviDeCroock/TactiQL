import { startQuery, type Todo, type User } from '../../graphql';
const seen = new Map<string, User>();
function remember(u: User) { seen.set(u.id, u); }
function Reader() { return <i>{[...seen.values()].map((u) => u.email)}</i>; }
function First() { const q = startQuery(); remember(q.viewer); return <b>{q.viewer.name}</b>; }
export function App() { return <div><First /><Reader /></div>; }
