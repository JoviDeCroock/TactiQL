import { createContext, useContext, useMemo } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';

// One context, provided with the same data written six ways. A reader's `session.todos` is
// the `todos` member: never `viewer.todos`, although a User has a field of that name.
const Session = createContext<{ viewer: User | null; todos: readonly Todo[] }>({ viewer: null, todos: [] });

function Reader() {
  const session = useContext(Session);
  return <i>{session.viewer?.name}{session.todos.map((todo) => todo.done)}</i>;
}

export function Literal() {
  const query = startQuery();
  const viewer = query.viewer;
  const todos = query.todos({ limit: 2 });
  return <Session value={{ viewer, todos }}><Reader /></Session>;
}

export function Memo() {
  const query = startQuery();
  const viewer = query.viewer;
  const todos = query.todos({ limit: 2 });
  const value = useMemo(() => ({ viewer, todos }), [viewer, todos]);
  return <Session value={value}><Reader /></Session>;
}

export function MemoBody() {
  const query = startQuery();
  const value = useMemo(() => {
    return { viewer: query.viewer, todos: query.todos({ limit: 2 }) };
  }, [query]);
  return <Session value={value}><Reader /></Session>;
}

export function Held() {
  const query = startQuery();
  const value = { viewer: query.viewer, todos: query.todos({ limit: 2 }) };
  return <Session value={value}><Reader /></Session>;
}

export function Spread() {
  const query = startQuery();
  const base = { viewer: query.viewer };
  return <Session value={{ ...base, todos: query.todos({ limit: 2 }) }}><Reader /></Session>;
}

export function Either({ signedIn }: { signedIn: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit: 2 });
  return <Session value={signedIn ? { viewer: query.viewer, todos } : { viewer: null, todos }}><Reader /></Session>;
}
