import { startQuery, type Todo } from './graphql';
import { TodoItem } from './TodoItem';

function countDone(todos: readonly Todo[]) {
  return todos.filter((todo) => todo.done).length;
}

export function TodoList() {
  const query = startQuery();
  const todos = query.todos({ limit: 20, status: 'OPEN' });
  return (
    <ul>
      <li>{countDone(todos)} done</li>
      {todos.map((todo) => (
        <TodoItem key={todo.id} todo={todo} />
      ))}
    </ul>
  );
}
