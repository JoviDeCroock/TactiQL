import { startQuery, type Todo } from '../graphql';

declare function log(value: unknown): void;

const MemoRow = memo(function MemoRow({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  return <li onClick={() => onSelect(todo)}>{todo.id}</li>;
});

function PickRow({ todo, onSelect }: { todo: Todo; onSelect: (todo: Pick<Todo, 'id' | 'done'>) => void }) {
  return <li onClick={() => onSelect(todo)}>{todo.text}</li>;
}

function Generic<T>(props: { items: readonly T[]; render: (item: T) => JSX.Element }) {
  return <ul>{props.items.map((item) => props.render(item))}</ul>;
}

export function Wrapped() {
  const q = startQuery();
  const todos = q.todos({ limit: 7 });
  return todos.map((todo) => (
    <div key={todo.id}>
      <MemoRow todo={todo} onSelect={(t) => log(t.text)} />
      <PickRow todo={todo} onSelect={(t) => log(t.done)} />
      <Generic items={todos} render={(t) => <b>{t.author?.name}</b>} />
    </div>
  ));
}
