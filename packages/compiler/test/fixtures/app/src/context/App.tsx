import { startQuery, type Todo } from '../graphql';
import { Header } from './Header';
import { Badge, Menu } from './Menu';
import { TodoContext, ViewerContext } from './viewer';

// Provides query data through an object made with useMemo.
export function App() {
  const viewer = startQuery().viewer;
  const session = useMemo(() => ({ viewer, signOut: () => {} }), [viewer]);
  return (
    <ViewerContext.Provider value={session}>
      <Header />
      <Menu />
      <Badge />
    </ViewerContext.Provider>
  );
}

// Compound components: a prop that is a fragment, provided to the panels inside.
function Tabs({ todo, children }: { todo: Todo; children?: unknown }) {
  return <TodoContext value={todo}>{children}</TodoContext>;
}

function Panel() {
  const todo = useContext(TodoContext);
  return <p>{todo?.text}</p>;
}

export function Page() {
  const todo = startQuery().todo({ id: '1' });
  return todo ? (
    <Tabs todo={todo}>
      <Panel />
    </Tabs>
  ) : null;
}
