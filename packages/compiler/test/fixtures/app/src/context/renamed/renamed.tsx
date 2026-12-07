import * as React from 'react';
import { createContext, use as read, useContext as uc } from 'react';
import { createContext as createPreactContext } from 'preact';
import { useContext as usePreact } from 'preact/hooks';
import { startQuery, type Todo, type User } from '../../graphql';

// The hook is recognised by what it is, not by its name.
const Viewer = createContext<User | null>(null);
const Current = createPreactContext<Todo | null>(null);
export const Locale = createContext('en');

function Renamed() {
  return <i>{uc(Viewer)?.name}</i>;
}
function Namespaced() {
  return <i>{React.useContext(Viewer)?.avatar({ size: 8 })}</i>;
}
function UseRenamed() {
  return <i>{read(Viewer)?.id}</i>;
}
function UseNamespaced() {
  return <i>{React.use(Viewer)?.todos.length}</i>;
}
// An ambient value through the renamed hook: the query computes useContext(Locale).
function Note({ todo }: { todo: Todo }) {
  const locale = uc(Locale);
  return <i>{todo.note({ locale })}</i>;
}
function PreactRenamed() {
  return <i>{usePreact(Current)?.text}</i>;
}

export function Renames() {
  const query = startQuery();
  return (
    <Viewer value={query.viewer}>
      <Renamed />
      <Namespaced />
      <UseRenamed />
      <UseNamespaced />
      <Current.Provider value={query.todo({ id: 't1' })}>
        <PreactRenamed />
      </Current.Provider>
      {query.todos({ limit: 1 }).map((todo) => <Note key={todo.id} todo={todo} />)}
    </Viewer>
  );
}
