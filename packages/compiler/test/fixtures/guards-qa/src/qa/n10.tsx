import { startQuery, type Todo } from '../graphql';

function Details({ todo }: { todo: Todo }) { return <>{todo.text}</>; }

export function Prop({ mode }: { mode: string }) {
  const todo = startQuery().todo;
  switch (mode) { case 'full': return <Details todo={todo} />; default: return null; }
}

export function FallThrough() {
  const todo = startQuery().todo;
  switch (todo.status) {
    case 'new':
    case 'open':
      return <Details todo={todo} />;
    default:
      return null;
  }
}

export function Default() {
  const todo = startQuery().todo;
  switch (todo.status) {
    case 'done': return null;
    default: return <Details todo={todo} />;
  }
}

export function ElseIf() {
  const todo = startQuery().todo;
  if (todo.status === 'new') return null;
  else if (todo.priority > 2) return <Details todo={todo} />;
  return null;
}

export function Filtered() {
  const todos = startQuery().todos;
  return <ul>{todos.filter((item) => item.done).map((item) => <Details key={item.id} todo={item} />)}</ul>;
}

const details = (todo: Todo) => todo.text;
export function OptionalCall() {
  const todo = startQuery().todo;
  return (todo.done ? details : undefined)?.(todo);
}

export function OptionalMember() {
  const todo = startQuery().todo;
  return (todo.done ? todo : undefined)?.summary;
}

export function OptionalElement({ k }: { k: 'summary' | 'text' }) {
  const todo = startQuery().todo;
  return (todo.done ? todo : undefined)?.[k];
}

export function Narrowed() {
  const results = startQuery().todos;
  return <ul>{results.map((result) => {
    switch (result.__typename) { case 'Todo': return <Details key={result.id} todo={result} />; default: return null; }
  })}</ul>;
}
