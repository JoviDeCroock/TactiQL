import { createContext, useContext, useMemo } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';
import { pair } from './session';

// One context, provided with the same data written ten ways. A reader's `session.todos` is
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

// Made by a helper: a function declaration, an arrow of another module, one that spreads
// its argument, one that returns conditionally.
function session(viewer: User | null, todos: readonly Todo[]) {
  return { viewer, todos };
}
function extend(base: { viewer: User | null }, todos: readonly Todo[]) {
  return { ...base, todos };
}
function either(signedIn: boolean, viewer: User | null, todos: readonly Todo[]) {
  if (signedIn) return { viewer, todos };
  return { viewer: null, todos };
}

export function Declared() {
  const query = startQuery();
  return <Session value={session(query.viewer, query.todos({ limit: 2 }))}><Reader /></Session>;
}

export function Imported() {
  const query = startQuery();
  return <Session value={pair(query.viewer, query.todos({ limit: 2 }))}><Reader /></Session>;
}

export function Extended() {
  const query = startQuery();
  return <Session value={extend({ viewer: query.viewer }, query.todos({ limit: 2 }))}><Reader /></Session>;
}

export function Returned({ signedIn }: { signedIn: boolean }) {
  const query = startQuery();
  return <Session value={either(signedIn, query.viewer, query.todos({ limit: 2 }))}><Reader /></Session>;
}
