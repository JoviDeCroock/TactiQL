import { createContext, useContext } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';

// A context's value type written as more than a plain object type: each is followed by its members.
interface Session { viewer: User | null; todos: readonly Todo[] }
type Named = Session & { depth: number };

const Both = createContext<Session & { depth: number }>({ viewer: null, todos: [], depth: 0 });
const Either = createContext<{ kind: 'a'; viewer: User | null } | { kind: 'b'; viewer: User | null; extra: number } | null>(null);
const Aliased = createContext<Named | null>(null);
const Some = createContext<Partial<Session>>({});
const Fixed = createContext<Readonly<Session> | null>(null);
const Picked = createContext<Pick<Session, 'viewer'> | null>(null);

function Readers() {
  const both = useContext(Both);
  return (
    <ul>
      <li>{both.viewer?.name}{both.todos.map((todo) => todo.text)}</li>
      <li>{useContext(Either)?.viewer?.avatar({ size: 8 })}</li>
      <li>{useContext(Aliased)?.todos.map((todo) => todo.done)}</li>
      <li>{useContext(Some).viewer?.id}</li>
      <li>{useContext(Fixed)?.viewer?.name}</li>
      <li>{useContext(Picked)?.viewer?.todos.length}</li>
    </ul>
  );
}

export function Shapes() {
  const query = startQuery();
  const session = { viewer: query.viewer, todos: query.todos({ limit: 2 }) };
  return (
    <Both value={{ ...session, depth: 0 }}>
      <Either value={{ kind: 'a', viewer: query.viewer }}>
        <Aliased value={{ viewer: query.viewer, todos: session.todos, depth: 1 }}>
          {/* A member left out of the literal, and an empty list: nothing for the readers to read there. */}
          <Some value={{ viewer: query.viewer }}>
            <Fixed value={{ viewer: query.viewer, todos: [] }}>
              <Picked value={{ viewer: query.viewer }}>
                <Readers />
              </Picked>
            </Fixed>
          </Some>
        </Aliased>
      </Either>
    </Both>
  );
}
