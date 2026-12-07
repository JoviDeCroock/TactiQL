import { startQuery, type User } from '../../graphql';

const Author = createContext<User | null>(null);

// A prop of the reader: what is passed for it is out of sight here.
function FromProp({ render }: { render: (user: User | null) => unknown }) {
  return <Author.Consumer>{render}</Author.Consumer>;
}

// A function picked at runtime from an object, and one a call returns.
declare const renderers: Record<string, (user: User | null) => unknown>;
declare function makeRenderer(): (user: User | null) => unknown;
function Picked({ kind }: { kind: string }) {
  return (
    <>
      <Author.Consumer>{renderers[kind]!}</Author.Consumer>
      <Author.Consumer>{makeRenderer()}</Author.Consumer>
    </>
  );
}

export function App() {
  const viewer = startQuery().viewer;
  return (
    <Author value={viewer}>
      <FromProp render={(user) => user?.name} />
      <Picked kind="a" />
    </Author>
  );
}
