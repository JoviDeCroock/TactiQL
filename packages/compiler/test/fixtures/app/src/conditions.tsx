import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function Conditional(props: { showAuthor: boolean; details: boolean }) {
  const query = startQuery();
  const todos = query.todos({ limit: 3 });
  return todos.map((todo) => (
    <div>
      {todo.text}
      {props.showAuthor && todo.author?.name}
      {props.details ? <TodoItem todo={todo} /> : todo.done}
    </div>
  ));
}

export function Deferred(props: { enabled: boolean }) {
  const query = startQuery();
  const viewer = query.viewer;
  // The handler runs later, when `props.enabled` may differ from what it was when the
  // query started, so `name` has to be fetched regardless.
  const onClick = () => props.enabled && console.log(viewer?.name);
  return <button onClick={onClick}>{props.enabled && viewer?.id}</button>;
}
