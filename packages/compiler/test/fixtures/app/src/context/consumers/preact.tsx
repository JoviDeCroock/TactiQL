import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import { startQuery, type User } from '../../graphql';

// Preact: a hook reader, a consumer written in place and one that names its function.
const Viewer = createContext<{ viewer: User | null } | null>(null);

function Reader() {
  return <b>{useContext(Viewer)?.viewer?.name}</b>;
}
function Consumed() {
  return <Viewer.Consumer>{(session) => <b>{session?.viewer?.id}</b>}</Viewer.Consumer>;
}
function named(session: { viewer: User | null } | null) {
  return <b>{session?.viewer?.avatar({ size: 7 })}</b>;
}
function NamedConsumer() {
  return <Viewer.Consumer>{named}</Viewer.Consumer>;
}

export function App() {
  const viewer = startQuery().viewer;
  return (
    <Viewer.Provider value={{ viewer }}>
      <Reader />
      <Consumed />
      <NamedConsumer />
    </Viewer.Provider>
  );
}
