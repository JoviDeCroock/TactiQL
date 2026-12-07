import { startQuery, type Todo } from '../../graphql';
class Bag { items: Todo[] = []; add(t: Todo) { this.items.push(t); } texts() { return this.items.map((t) => t.createdAt); } }
export function App() {
  const q = startQuery();
  const bag = new Bag();
  q.todos({ limit: 2 }).forEach((t) => bag.add(t));
  return <div>{bag.texts()}{bag.items.map((t) => t.status)}</div>;
}
