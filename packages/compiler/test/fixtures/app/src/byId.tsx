import { startQuery } from './graphql';

// Selection kept in state as an id; the object is looked up in the current data.
export function ById() {
  const q = startQuery();
  const todos = q.todos({});
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const selected = todos.find((todo) => todo.id === selectedId);
  return [selected?.text, selected?.author?.name, setSelectedId];
}
