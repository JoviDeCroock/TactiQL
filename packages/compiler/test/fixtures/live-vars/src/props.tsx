import type { Todo } from './graphql';
import { propped } from './queries';

// Conditions on a reader component's own props and state.
function Tags({ todo, open }: { todo: Todo; open: boolean }) {
  return open ? <p>{todo.tags.join(', ')}</p> : null;
}
export function App() {
  const [open] = useState(false);
  const [notes] = useState(false);
  const todo = propped.data.value;
  return todo ? <section><Tags todo={todo} open={open} />{notes && todo.note()}</section> : null;
}
