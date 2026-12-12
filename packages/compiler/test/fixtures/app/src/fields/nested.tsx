import { useState } from 'react';
import { startQuery, type Todo } from '../graphql';

// `tactiql print --fields`: guards written in functions nested in the one that starts the query.

// In an array callback: `show` is local state the fragment-less query cannot have.
export function InCallback() {
  const [show] = useState(() => Math.random() > 0.5);
  const todos = startQuery().todos({ limit: 2 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{show ? todo.text : null}</li>)}</ul>;
}

// In a helper the component calls: its parameter is a fragment argument, kept as @include.
function titleOf(todo: Todo, full: boolean) {
  return full ? todo.note() : todo.id;
}
export function InHelperKept({ full }: { full: boolean }) {
  const todo = startQuery().todo({ id: '1' });
  return <p>{todo && titleOf(todo, full)}</p>;
}

// In a helper the component calls: a call the query cannot make.
function tagsOf(todo: Todo) {
  return new Date().getDay() === 0 ? todo.tags.join(', ') : '';
}
export function InHelperCall() {
  const todo = startQuery().todo({ id: '2' });
  return <p>{todo && tagsOf(todo)}</p>;
}

// In an event handler: it runs after the query started, whatever `enabled` was then.
export function InHandler({ enabled }: { enabled: boolean }) {
  const viewer = startQuery().viewer;
  return <button onClick={() => enabled && console.log(viewer?.name)}>{viewer?.id}</button>;
}

// Around an event handler: the read in it is not under the guard when the query starts.
export function AroundHandler({ enabled }: { enabled: boolean }) {
  const todos = startQuery().todos({ limit: 3 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{enabled && <button onClick={() => console.log(todo.done)}>log</button>}</li>)}</ul>;
}
