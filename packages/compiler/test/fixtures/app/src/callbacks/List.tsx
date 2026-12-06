import { startQuery } from '../graphql';
import { Row } from './Row';

declare function track(value: unknown): void;

export function List() {
  const q = startQuery();
  const [selected, setSelected] = useState<string | undefined>(undefined);
  return q.todos({ limit: 10 }).map((todo) => (
    <Row key={todo.id} todo={todo} onSelect={(t) => { setSelected(t.id); track(t.done); }} />
  ));
}
