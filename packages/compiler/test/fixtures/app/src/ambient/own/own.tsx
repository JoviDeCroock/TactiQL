import { startQuery, type Todo } from '../../graphql';
import { CFG, Detailed, show } from '../guards/settings';
import { LocaleContext } from '../session';

// The component that starts the query reads a context of its own after the start: read again where it starts.
function Note({ todo }: { todo: Todo }) {
  return <i>{todo.note({ locale: useContext(LocaleContext).locale })}{useContext(Detailed) && todo.text}</i>;
}
export function Owner() {
  const query = startQuery();
  const settings = useContext(LocaleContext);
  const detailed = useContext(Detailed);
  return (
    <div>
      <b>{query.todo({ id: '1' })?.note({ locale: settings.locale })}</b>
      {query.todos({ limit: detailed ? 1 : 2 }).map((todo) => <Note key={todo.id} todo={todo} />)}
    </div>
  );
}
export function Inline() {
  const query = startQuery();
  return <b>{query.todo({ id: '2' })?.note({ locale: useContext(LocaleContext).locale })}/{useContext(Detailed) && query.viewer?.name}</b>;
}

// A fragment's `.peek()`: the component that starts the query reads `.value`, so it starts again when the signal changes.
function Peek({ todo }: { todo: Todo }) {
  return <i>{todo.comments({ first: show.peek() ? 1 : 2 }).length}/{CFG.detailed && show.peek() && String(todo.done)}</i>;
}
export function PeekOwner() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Peek key={todo.id} todo={todo} />);
}
