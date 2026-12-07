import { startQuery, type User } from '../../graphql';
import { renderAuthor } from './render';

const Author = createContext<User | null>(null);
const Session = createContext<{ viewer: User | null } | null>(null);

// A function declaration as the consumer's child.
function renderName(user: User | null) {
  return <i>{user?.name}</i>;
}
function Declared() {
  return <Author.Consumer>{renderName}</Author.Consumer>;
}

// A const arrow, a local function, useCallback, useMemo and a pick between two.
const renderId = (user: User | null) => <i>{user?.id}</i>;
function Local({ big }: { big: boolean }) {
  const small = (user: User | null) => <i>{user?.avatar({ size: 1 })}</i>;
  const large = useCallback((user: User | null) => <i>{user?.avatar({ size: 2 })}</i>, []);
  const memoized = useMemo(() => (user: User | null) => <i>{user?.avatar({ size: 3 })}</i>, []);
  return (
    <>
      <Author.Consumer>{renderId}</Author.Consumer>
      <Author.Consumer>{big ? large : small}</Author.Consumer>
      <Author.Consumer>{memoized}</Author.Consumer>
    </>
  );
}

// Imported from another module.
function Imported() {
  return <Author.Consumer>{renderAuthor}</Author.Consumer>;
}

// Function literals in branches, and the children attribute.
function Branches({ big }: { big: boolean }) {
  return (
    <>
      <Author.Consumer>{big ? (user) => <i>{user?.todos.length}</i> : renderName}</Author.Consumer>
      <Author.Consumer children={(user) => <b>{user?.avatar({ size: 5 })}</b>} />
    </>
  );
}

// An object context: the function takes it apart.
function sessionName(session: { viewer: User | null } | null) {
  return <i>{session?.viewer?.avatar({ size: 6 })}</i>;
}
function OfObject() {
  return <Session.Consumer>{sessionName}</Session.Consumer>;
}

export function App() {
  const viewer = startQuery().viewer;
  return (
    <Author value={viewer}>
      <Session value={{ viewer }}>
        <Declared />
        <Local big />
        <Local big={false} />
        <Imported />
        <Branches big={false} />
        <OfObject />
      </Session>
    </Author>
  );
}
