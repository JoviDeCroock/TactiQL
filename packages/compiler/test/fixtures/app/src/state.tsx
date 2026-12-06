import { startQuery, type Todo } from './graphql';

const Selected = createContext<Todo | null>(null);
declare const selection: { get(): Todo | undefined };

// Values that live across renders are not traced: they may hold data of a query that
// has changed since.
export function Stored() {
  const q = startQuery();
  const todos = q.todos({});
  const [selected, setSelected] = useState(todos[0]);
  const last = useRef<Todo | undefined>(undefined);
  const fromContext = useContext(Selected);
  const store = useStore(selection);
  const open = useMemo(() => todos.filter((todo) => !todo.done), [todos]);
  return [selected?.text, last.current?.text, fromContext?.text, store.value?.text, open[0]?.id, setSelected];
}
