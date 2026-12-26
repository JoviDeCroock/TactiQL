import { startQuery, type Todo } from '../../graphql';
function Tag({ todo }: { todo: Todo }) { return <b>{todo.tags.join()}</b>; }
function T() { const q = startQuery(); const list: Todo[] = []; q.todos({ limit: 2 }).forEach((t) => list.push(t)); return <i>{list.map((t) => <Tag key={t.id} todo={t} />)}{JSON.stringify(list.map((t) => t.done))}</i>; }

export function App() { return <T />; }
