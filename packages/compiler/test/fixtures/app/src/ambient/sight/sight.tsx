import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';
import { Locale } from '../providers/providers';

function Note({ todo }: { todo: Todo }) {
  return <i>{todo.note({ locale: useContext(Locale) })}</i>;
}

// Providers in plain sight on the way: TACTIQL1137.

// A layout the element is handed to as a prop other than children.
function Layout({ header }: { header: ReactNode }) {
  return <Locale value="fr"><header>{header}</header></Locale>;
}
export function PropOfLayout() {
  const todo = startQuery().todo({ id: 't1' });
  return <Layout header={todo && <Note todo={todo} />} />;
}

// A provider given its props with a spread.
function Spread({ todo, ...rest }: { todo: Todo; value: string }) {
  return <Locale {...rest}><Note todo={todo} /></Locale>;
}
export function SpreadProvider() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Spread todo={todo} value="fr" />;
}

// Inside the provider of the data, around the reader of that data.
export const Current = createContext<Todo | null>(null);
function Reader() {
  const todo = useContext(Current);
  return <i>{todo?.note({ locale: useContext(Locale) })}</i>;
}
export function InsideDataProvider() {
  const todo = startQuery().todo({ id: 't1' });
  return <Current value={todo}><Locale value="fr"><Reader /></Locale></Current>;
}
