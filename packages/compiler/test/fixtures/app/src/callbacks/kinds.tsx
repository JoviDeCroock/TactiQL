import { startMutation, startQuery, type Todo } from '../graphql';

declare function log(value: unknown): void;

function OptionalRow({ todo, onSelect }: { todo: Todo; onSelect?: (todo: Todo) => void }) {
  return <li onClick={() => onSelect?.(todo)}>{todo.id}</li>;
}

function Chooser({ todos, pick }: { todos: readonly Todo[]; pick: (todos: readonly Todo[]) => Todo | undefined }) {
  const picked = pick(todos);
  return <b>{picked?.text}</b>;
}

// Functions passed by name, through useCallback, and either of two.
export function Kinds(props: { compact: boolean }) {
  const q = startQuery();
  const todos = q.todos({ limit: 4 });
  const onAuthor = useCallback((todo: Todo) => log(todo.author?.name), []);
  function onComments(todo: Todo) {
    log(todo.comments({ first: 1 }).length);
  }
  return (
    <div>
      {todos.map((todo) => (
        <div key={todo.id}>
          <OptionalRow todo={todo} onSelect={onAuthor} />
          <OptionalRow todo={todo} onSelect={onComments} />
          <OptionalRow todo={todo} onSelect={props.compact ? (t) => log(t.done) : undefined} />
          <OptionalRow todo={todo} />
        </div>
      ))}
      <Chooser todos={todos} pick={(all) => all.find((todo) => todo.done)} />
    </div>
  );
}

// A fragment function whose data comes from a mutation result calls a callback with it.
function announce(todo: Todo, notify: (todo: Todo) => void) {
  if (todo.done) notify(todo);
}

export function AddButton() {
  const mutation = startMutation();
  return (
    <button
      onClick={async () => {
        const todo = await mutation.addTodo({ text: 'new' });
        announce(todo, (added) => log(added.author?.name));
      }}
    />
  );
}
