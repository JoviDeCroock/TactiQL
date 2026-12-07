import { createContext, useContext, useEffect } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';
import { CFG, shown } from '../writes/settings';

// The same shapes as way.tsx with the advice applied: the value set before the query
// starts, a copy changed, or the write moved to an effect.
function useTodos() {
  return startQuery().todos({ limit: 1 });
}
export function CallerGuard() {
  shown.on = true;
  const todos = useTodos();
  return todos.map((todo) => <li key={todo.id}>{shown.on && todo.text}</li>);
}
export function CallerArgument() {
  const todos = useTodos();
  const local = { ...CFG };
  local.size = 99;
  return todos.map((todo) => <li key={todo.id}>{todo.author?.avatar({ size: CFG.size })}{local.size}</li>);
}

export const Todos = createContext<Todo[] | null>(null);
function GuardReader() {
  const todos = useContext(Todos);
  useEffect(() => { shown.on = true; }, []);
  return todos?.map((todo) => <li key={todo.id}>{shown.on && String(todo.done)}</li>);
}
export function ReaderGuard() {
  return <Todos value={startQuery().todos({ limit: 1 })}><GuardReader /></Todos>;
}

function useWritten() {
  shown.on = true;
  return startQuery().todos({ limit: 2 });
}
export function HookWrites() {
  return useWritten().map((todo) => <li key={todo.id}>{shown.on && todo.text}</li>);
}

export const Viewer = createContext<User | null>(null);
export function ProviderWrites() {
  CFG.size = 12;
  const viewer = startQuery().viewer;
  return <Viewer value={viewer}><Plain /></Viewer>;
}
function Plain() {
  return <i>{useContext(Viewer)?.avatar({ size: CFG.size })}</i>;
}
