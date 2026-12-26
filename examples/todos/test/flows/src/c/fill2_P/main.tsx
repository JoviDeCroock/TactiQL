import { startQuery, type SearchResult } from '../../graphql';
function P() { const q = startQuery(); const list: SearchResult[] = []; q.search({ text: 'x' }).forEach((r) => list.push(r)); return <i>{list.map((r) => (r.__typename === 'Product' ? r.title : r.__typename === 'User' ? r.joined : r.createdAt))}</i>; }

export function App() { return <P />; }
