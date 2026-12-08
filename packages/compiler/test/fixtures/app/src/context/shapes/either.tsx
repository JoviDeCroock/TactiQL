import { createContext, useContext } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';

// A context whose value is an object or a primitive: readers narrow it before they read a
// member, and what they read of the object is selected in its providers' queries. A
// provider of a string gives them nothing to read.
type Session = { viewer: User | null; todos: readonly Todo[] };
const Status = createContext<Session | string>('signed out');
const Mixed = createContext<{ kind: 'a'; viewer: User | null } | { kind: 'b'; viewer: User | null } | number | null>(null);

function ByObject() {
  const status = useContext(Status);
  return <i>{typeof status === 'object' ? status.viewer?.name : status}</i>;
}
function ByString() {
  const status = useContext(Status);
  if (typeof status === 'string') return <i>{status}</i>;
  return <i>{status.todos.map((todo) => todo.text)}</i>;
}
function ByNumber() {
  const mixed = useContext(Mixed);
  return <i>{typeof mixed === 'number' ? mixed : mixed?.viewer?.avatar({ size: 8 })}</i>;
}

export function Either() {
  const query = startQuery();
  return (
    <Status value={{ viewer: query.viewer, todos: query.todos({ limit: 2 }) }}>
      <Mixed value={{ kind: 'a', viewer: query.viewer }}>
        <ByObject />
        <ByString />
        <ByNumber />
      </Mixed>
    </Status>
  );
}

// Signed out: a string, nothing for the readers to read.
export function SignedOut() {
  return (
    <Status value="signed out">
      <ByObject />
    </Status>
  );
}
