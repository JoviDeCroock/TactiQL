import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';
import { CFG, shown } from '../writes/settings';
import { Shell } from './shell';

// Writes on the way from where the query starts to the read, wherever the read is merged
// from: each is TACTIQL1004 at the write.

// A hook's caller, between the call and the read: a guard and an argument.
function useTodos() {
  return startQuery().todos({ limit: 1 });
}
export function CallerGuard() {
  const todos = useTodos();
  shown.on = true;
  return todos.map((todo) => <li key={todo.id}>{shown.on && todo.text}</li>);
}
export function CallerArgument() {
  const todos = useTodos();
  CFG.size = 99;
  return todos.map((todo) => <li key={todo.id}>{todo.author?.avatar({ size: CFG.size })}</li>);
}

// A context's reader, before the read.
export const Todos = createContext<Todo[] | null>(null);
function GuardReader() {
  const todos = useContext(Todos);
  shown.on = true;
  return todos?.map((todo) => <li key={todo.id}>{shown.on && String(todo.done)}</li>);
}
export function ReaderGuard() {
  return <Todos value={startQuery().todos({ limit: 1 })}><GuardReader /></Todos>;
}
export const Viewer = createContext<User | null>(null);
function ArgumentReader() {
  const viewer = useContext(Viewer);
  CFG.size = 77;
  return <i>{viewer?.avatar({ size: CFG.size })}</i>;
}
export function ReaderArgument() {
  return <Viewer value={startQuery().viewer}><ArgumentReader /></Viewer>;
}

// The hook itself, after its query starts, with the read in its caller.
function useWritten() {
  const todos = startQuery().todos({ limit: 2 });
  shown.on = true;
  return todos;
}
export function HookWrites() {
  return useWritten().map((todo) => <li key={todo.id}>{shown.on && todo.text}</li>);
}

// The provider's function after its query starts, before the provider.
export function ProviderWrites() {
  const viewer = startQuery().viewer;
  CFG.size = 12;
  return <Viewer value={viewer}><Plain /></Viewer>;
}
function Plain() {
  return <i>{useContext(Viewer)?.avatar({ size: CFG.size })}</i>;
}

// A hook's caller, before the element it hands the data to.
function Avatar({ user }: { user: User }) {
  return <i>{user.avatar({ size: CFG.size })}</i>;
}
function useViewer() {
  return startQuery().viewer;
}
export function CallerBeforeChild() {
  const viewer = useViewer();
  CFG.size = 24;
  return viewer && <Avatar user={viewer} />;
}

// A component the reader is the children of, in this module and in another.
function Frame({ children }: { children: ReactNode }) {
  Object.assign(CFG, { size: 16 });
  return <ul>{children}</ul>;
}
export function ChildrenOf() {
  const viewer = startQuery().viewer;
  return <Frame>{viewer && <Avatar user={viewer} />}</Frame>;
}
export function ChildrenOfImported() {
  const viewer = startQuery().viewer;
  return <Shell>{viewer && <Avatar user={viewer} />}</Shell>;
}

// A component the reader is an element-valued prop of.
function Page({ header }: { header: ReactNode }) {
  CFG.size = 20;
  return <header>{header}</header>;
}
export function PropOf() {
  const viewer = startQuery().viewer;
  return <Page header={viewer && <Avatar user={viewer} />} />;
}
