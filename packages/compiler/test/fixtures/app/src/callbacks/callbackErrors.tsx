import { startQuery, type Todo } from '../graphql';

declare function log(value: unknown): void;
declare function eachTodo(todos: readonly Todo[], visit: (todo: Todo) => void): void;
declare function subscribe(listener: (todo: Todo) => void): void;

function ERow({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  return <li onClick={() => onSelect(todo)}>{todo.id}</li>;
}

// Keeps the callback and calls it later, from code the compiler does not connect.
function Stored({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  const ref = useRef(onSelect);
  subscribe(onSelect);
  return <li onClick={() => ref.current(todo)}>{todo.id}</li>;
}

function EChooser({ todos, pick }: { todos: readonly Todo[]; pick: (todos: readonly Todo[]) => Todo | undefined }) {
  return <b>{pick(todos)?.text}</b>;
}

export function CallbackErrors(props: { handlers: Record<string, (todo: Todo) => void>; kind: string }) {
  const q = startQuery();
  const todos = q.todos({ limit: 1 });
  const Alias = ERow;
  const handlers = { onSelect: (todo: Todo) => log(todo.text) };
  eachTodo(todos, (todo) => log(todo.text));
  return todos.map((todo) => (
    <div key={todo.id}>
      <ERow todo={todo} onSelect={props.handlers[props.kind]!} />
      <Alias todo={todo} onSelect={(t) => log(t.done)} />
      <ERow todo={todo} {...handlers} />
      <Stored todo={todo} onSelect={(t) => log(t.author?.name)} />
      <EChooser todos={todos} pick={() => todos[0]} />
    </div>
  ));
}
