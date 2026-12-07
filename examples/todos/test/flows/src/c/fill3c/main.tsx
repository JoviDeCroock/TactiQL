import { startQuery, type Todo } from '../../graphql';
function Show({ get }: { get: () => string }) { return <i>{get()}</i>; }
export function App() {
  const q = startQuery();
  const list: Todo[] = [];
  q.todos({ limit: 2 }).forEach((t) => list.push(t));
  const first = () => list[0];
  const texts = () => list.map((t) => t.createdAt).join();
  return <div><Show get={texts} />{first()?.status}</div>;
}
