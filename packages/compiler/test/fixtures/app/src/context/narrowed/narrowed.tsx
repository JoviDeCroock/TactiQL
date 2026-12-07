import { startQuery, type Node, type SearchResult, type User } from '../../graphql';

// A context of one type, provided with a union or interface value narrowed to it.
const Person = createContext<User | null>(null);
const People = createContext<readonly User[] | null>(null);

function Name() {
  return <i>{useContext(Person)?.name}</i>;
}
function Names() {
  return <i>{useContext(People)?.map((user) => user.avatar({ size: 9 })).join(',')}</i>;
}

function isUser(value: SearchResult): value is User {
  return value.__typename === 'User';
}

// `__typename ===` in a map callback.
export function Mapped() {
  const results = startQuery().search({ text: 'a' });
  return <div>{results.map((result) => result.__typename === 'User' && <Person value={result}><Name /></Person>)}</div>;
}

// An interface, narrowed in a conditional.
export function Interface() {
  const node = startQuery().node({ id: 'u2' });
  return <div>{node?.__typename === 'User' ? <Person value={node}><Name /></Person> : null}</div>;
}

// A switch.
export function Switched() {
  const node = startQuery().node({ id: 'u3' });
  switch (node?.__typename) {
    case 'User':
      return <Person value={node}><Name /></Person>;
    default:
      return null;
  }
}

// A type predicate.
export function Predicate() {
  const results = startQuery().search({ text: 'b' });
  return <div>{results.map((result) => (isUser(result) ? <Person value={result}><Name /></Person> : null))}</div>;
}

// A list of a union filtered to one type.
export function Filtered() {
  const users = startQuery().search({ text: 'c' }).filter(isUser);
  return <People value={users}><Names /></People>;
}

// The value itself picked under a guard.
export function Guarded() {
  const node: Node | null = startQuery().node({ id: 'u4' });
  return <Person value={node?.__typename === 'User' ? node : null}><Name /></Person>;
}

// Control: a context of the interface, narrowed by its reader.
const AnyNode = createContext<Node | null>(null);
function NodeName() {
  const node = useContext(AnyNode);
  return <i>{node?.__typename === 'User' ? node.name : node?.id}</i>;
}
export function Abstract() {
  const node = startQuery().node({ id: 'u5' });
  return <AnyNode value={node}><NodeName /></AnyNode>;
}
