import { startQuery, type Todo } from '../graphql';
import { TodoItem } from '../TodoItem';

// Not generic: the render prop gets todos the component picks.
function Items(props: { todos: readonly Todo[]; renderItem: (todo: Todo, index: number) => JSX.Element }) {
  return <ul>{props.todos.map(props.renderItem)}</ul>;
}

function Each({ todos, render }: { todos: readonly Todo[]; render: (todo: Todo) => JSX.Element }) {
  return <ol>{todos.filter((todo) => !todo.done).map((todo) => render(todo))}</ol>;
}

export function RenderProps() {
  const q = startQuery();
  const todos = q.todos({ limit: 3 });
  return (
    <div>
      <Items todos={todos} renderItem={(todo, index) => <li key={index}>{todo.text}</li>} />
      <Each todos={todos} render={(todo) => <TodoItem todo={todo} />} />
    </div>
  );
}
