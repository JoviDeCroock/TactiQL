import { byId, cache, users } from './store';
export function Reader() { return <i>{cache.map((t) => t.createdAt)}|{byId.get('t1')?.status}|{[...users].map((u) => u.email)}</i>; }
