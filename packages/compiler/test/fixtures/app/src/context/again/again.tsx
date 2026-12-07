import { startQuery, type User } from '../../graphql';

// A reader that provides the context again with something added: the same data on the way down.
const Session = createContext<{ viewer: User | null; extra?: string } | null>(null);

function Inner() {
  const session = useContext(Session);
  return <i>{session?.viewer?.name}{session?.extra}</i>;
}
function Spread() {
  const session = useContext(Session);
  return session && <Session value={{ ...session, extra: 'spread' }}><Inner /></Session>;
}
function Member() {
  const session = useContext(Session);
  return session && <Session value={{ viewer: session.viewer, extra: 'member' }}><Inner /></Session>;
}
function Viewer() {
  return <b>{useContext(Session)?.viewer?.id}</b>;
}

export function App() {
  const viewer = startQuery().viewer;
  return (
    <Session value={{ viewer }}>
      <Spread />
      <Member />
      <Viewer />
    </Session>
  );
}

// Provided again with its members swapped: each reader's fields are selected on what it gets.
const Pair = createContext<{ a: User | null; b: User | null } | null>(null);
function PairInner() {
  const pair = useContext(Pair);
  return <i>{pair?.a?.name}/{pair?.b?.id}</i>;
}
function Swap() {
  const pair = useContext(Pair);
  return pair && <Pair value={{ a: pair.b, b: pair.a }}><PairInner /></Pair>;
}
export function Swapped() {
  const query = startQuery();
  return <Pair value={{ a: query.viewer, b: query.todo({ id: '1' })?.author ?? null }}><Swap /></Pair>;
}
