import { computed, signal, useComputed, useSignal, type Signal } from '@preact/signals';
import { startQuery } from '../graphql';

const limit = signal(3);
const shown = signal(false);
const doubled = computed(() => limit.value * 2);

// A signal is state: its value is known when the query starts, and a write in an event
// handler renders the component again, which starts the query again.
export function Cursor() {
  const cursor = useSignal<string | undefined>(undefined);
  const page = startQuery().todoPages({ first: 10, after: cursor.value });
  return <button onClick={() => (cursor.value = page.pageInfo.endCursor ?? undefined)}>{page.edges.length}</button>;
}

// The read after the handler, in a callback that runs while rendering.
export function MoreComments({ id }: { id: string }) {
  const first = useSignal(1);
  const todo = startQuery().todo({ id });
  return (
    <div>
      <button onClick={() => first.value++}>more</button>
      {todo?.comments({ first: first.value }).map((comment) => <p>{comment.body}</p>)}
    </div>
  );
}

// A signal received as a prop, a computed one, and `peek()`.
export function Received({ id, raw }: { id: Signal<string>; raw: Signal<string> }) {
  const trimmed = useComputed(() => raw.value.trim());
  const query = startQuery();
  return [query.todo({ id: id.value })?.text, query.todo({ id: trimmed.value })?.done, query.todo({ id: id.peek() })?.tags];
}

// A guard: the read gets @include.
export function Details() {
  const details = useSignal(false);
  const todos = startQuery().todos({});
  return (
    <div>
      <button onClick={() => (details.value = !details.value)}>details</button>
      {details.value && todos.map((todo) => <p>{todo.text}</p>)}
    </div>
  );
}

// Module signals, and writes in effects and in named handlers (also through useCallback).
export function Module() {
  const query = startQuery();
  const viewer = shown.value ? query.viewer : null;
  const reset = () => {
    limit.value = 3;
  };
  const toggle = useCallback(() => (shown.value = !shown.value), []);
  useEffect(() => {
    limit.value = 10;
  }, []);
  return (
    <div onClick={toggle} onReset={reset}>
      {viewer?.name}
      {query.todos({ limit: limit.value }).length}
      {query.todos({ offset: doubled.peek() }).length}
    </div>
  );
}
