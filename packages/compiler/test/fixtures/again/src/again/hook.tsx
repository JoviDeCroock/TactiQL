import { startQuery, type Todo } from '../graphql';

/** startQuery(todo) in a hook of its own. */
function useMore(todo: Todo) {
  return startQuery(todo);
}

function Author({ todo }: { todo: Todo }) {
  const more = useMore(todo);
  return <span>{more.author.name}</span>;
}

/** The note is on <Author>, the element a guard could wrap, not on the hook's call. */
export function HookList() {
  const todos = startQuery().todos;
  return <div>{todos.map((todo) => <Author key={todo.id} todo={todo} />)}</div>;
}

function Row({ todo }: { todo: Todo }) {
  return <li><Author todo={todo} /></li>;
}

/** Two components on the way: the note is on the element that renders the one asking. */
export function RowList() {
  const todos = startQuery().todos;
  return <ul>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
