import { startQuery, type Todo } from '../../graphql';

// Defaults that hold no schema data, whatever their type says: an empty list, an object of one.
const List = createContext<Todo[]>([]);
const Boxed = createContext<{ todos: readonly Todo[]; first: Todo | null }>({ todos: [] as Todo[], first: null });

function Texts() {
  return <i>{useContext(List).map((todo) => todo.text).join(',')}</i>;
}
function Firsts() {
  const { todos, first } = useContext(Boxed);
  return <i>{todos.map((todo) => todo.done).join(',')}{first?.text}</i>;
}

export function App() {
  const todos = startQuery().todos({ limit: 2 });
  return (
    <List value={todos}>
      <Boxed value={{ todos, first: todos[0] ?? null }}>
        <Texts />
        <Firsts />
      </Boxed>
    </List>
  );
}

// Outside every provider: the defaults.
export function Outside() {
  return (
    <>
      <Texts />
      <Firsts />
    </>
  );
}
