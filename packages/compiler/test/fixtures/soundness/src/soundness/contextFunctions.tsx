import { createContext, type ReactNode, useContext } from 'react';
import { startQuery, type Todo } from '../graphql';

// A function provided in a context and called by its readers with schema data: what it reads is selected where they are rendered.
const Show = createContext<(todo: Todo) => ReactNode>(() => '');
function Row({ todo }: { todo: Todo }) {
  const show = useContext(Show);
  return <b>{show(todo)}</b>;
}
function showDone(todo: Todo) {
  return todo.done;
}
export function Named() {
  return <Show value={showDone}>{startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} />)}</Show>;
}
export function Inline() {
  return <Show value={(todo) => todo.text}>{startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} />)}</Show>;
}
export function Provider() {
  return <Show.Provider value={(todo: Todo) => todo.author?.name}>{startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} />)}</Show.Provider>;
}
export function Twice() {
  const todos = startQuery().todos({ limit: 2 });
  return (
    <Show value={(todo) => todo.id}>
      <Show value={(todo) => todo.tags}>{todos.map((todo) => <Row key={todo.id} todo={todo} />)}</Show>
    </Show>
  );
}
