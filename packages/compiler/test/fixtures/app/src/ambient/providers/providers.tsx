import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';

export const Locale = createContext('en');

function Note({ todo }: { todo: Todo }) {
  return <i>{todo.note({ locale: useContext(Locale) })}</i>;
}

// The provider in the component that starts the query (TACTIQL1137 before this round too).
export function Owner() {
  const todo = startQuery().todo({ id: 't1' });
  return <Locale value="fr">{todo && <Note todo={todo} />}</Locale>;
}

// In a component between the two.
function Middle({ todo }: { todo: Todo }) {
  return <Locale value="fr"><Note todo={todo} /></Locale>;
}
export function Between() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Middle todo={todo} />;
}

// Around the caller of a hook that starts the query.
function useTodo() {
  return startQuery().todo({ id: 't1' });
}
export function HookCaller() {
  const todo = useTodo();
  return <Locale value="fr">{todo && <Note todo={todo} />}</Locale>;
}

// In a function the element is handed to.
function wrap(children: ReactNode) {
  return <Locale value="fr">{children}</Locale>;
}
export function Helper() {
  const todo = startQuery().todo({ id: 't1' });
  const element = todo && <Note todo={todo} />;
  return wrap(element);
}

// In a component that takes the element as children.
function Layout({ children }: { children: ReactNode }) {
  return <Locale value="fr">{children}</Locale>;
}
export function Children() {
  const todo = startQuery().todo({ id: 't1' });
  return <Layout>{todo && <Note todo={todo} />}</Layout>;
}
