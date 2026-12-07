import { defineQuery, startQuery, type Todo, type User } from '../../graphql';
import { CFG, Detailed, show } from './settings';

// A condition every query can compute for itself is an `@include`, in a fragment, a hook's
// caller, a context's reader and a definition's reader; anything else selects regardless.
function ConstMember({ todo }: { todo: Todo }) {
  return <i>{CFG.detailed && todo.text}</i>;
}
function DeepMember({ todo }: { todo: Todo }) {
  return <i>{CFG.deep.on ? String(todo.done) : 'no'}</i>;
}
function Signal({ todo }: { todo: Todo }) {
  return <i>{show.value && todo.tags.length}</i>;
}
function ContextCall({ todo }: { todo: Todo }) {
  return <i>{useContext(Detailed) && todo.author?.name}</i>;
}
function ContextConst({ todo }: { todo: Todo }) {
  const detailed = useContext(Detailed);
  return <i>{detailed && todo.note({ locale: 'x' })}</i>;
}
function EarlyExit({ todo }: { todo: Todo }) {
  if (!CFG.detailed) return <i>none</i>;
  return <i>{todo.comments({ first: 1 }).length}</i>;
}
function PropExit({ todo, on }: { todo: Todo; on: boolean }) {
  if (!on) return <i>off</i>;
  return <i>{todo.author?.id}</i>;
}

export function App({ on }: { on: boolean }) {
  return startQuery().todos({ limit: 1 }).map((todo) => (
    <div key={todo.id}>
      <ConstMember todo={todo} />
      <DeepMember todo={todo} />
      <Signal todo={todo} />
      <ContextCall todo={todo} />
      <ContextConst todo={todo} />
      <EarlyExit todo={todo} />
      <PropExit todo={todo} on={on} />
    </div>
  ));
}

// The same values, given by a provider above where the query starts.
export function Wrapped() {
  return <Detailed value={false}><App on={false} /></Detailed>;
}

function useTodo() {
  return startQuery().todo({ id: '2' });
}
export function HookCaller() {
  const todo = useTodo();
  return <b>{CFG.detailed && todo?.text}/{show.value && String(todo?.done)}/{useContext(Detailed) && todo?.tags.length}</b>;
}

const Viewer = createContext<User | null>(null);
function Reader() {
  const viewer = useContext(Viewer);
  return <b>{CFG.detailed && viewer?.name}/{show.value && viewer?.id}/{useContext(Detailed) && viewer?.todos.length}</b>;
}
export function Provider() {
  return <Viewer value={startQuery().viewer}><Reader /></Viewer>;
}

export const third = defineQuery((query) => query.todo({ id: '3' }));
export function DefinitionReader() {
  const todo = startQuery(third);
  return <b>{CFG.detailed && todo?.text}/{show.value && String(todo?.done)}</b>;
}
