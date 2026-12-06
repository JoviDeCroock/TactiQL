import { TodoItem } from '../TodoItem';
import * as hooks from './useTodos';
import { useDashboard, useOpen, useTodos, useTodos as useAliased, useViewer } from './useTodos';

export function TodoCount(props: { showAuthor: boolean }) {
  const todos = useTodos(10);
  const more = useAliased(5);
  const viaNamespace = hooks.useTodos(3);
  const { todos: recent, viewer } = useDashboard();
  return (
    <div>
      {todos.filter((todo) => todo.done).length}
      {more.map((todo) => (props.showAuthor ? todo.author?.name : todo.text))}
      {viaNamespace[0] && <TodoItem todo={viaNamespace[0]} />}
      {recent.map((todo) => todo.id)} {viewer?.name} {useViewer()?.id}
      {useOpen().map((todo) => todo.text)}
    </div>
  );
}
