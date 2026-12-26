import { startQuery, type User } from '../../graphql';
function useViewer() { return startQuery().viewer; }
function A() { const q = startQuery(); const v = useViewer(); const users: User[] = []; users.push(v); users.push(q.todo({ id: 't1' })!.author); return <i>{users.map((u) => u.email)}</i>; }
function J({ show = true }: { show?: boolean }) { const q = startQuery(); const list: User[] = []; if (show) list.push(q.viewer); return <i>{list[0]?.email}</i>; }

export function App() { return <A />; }
