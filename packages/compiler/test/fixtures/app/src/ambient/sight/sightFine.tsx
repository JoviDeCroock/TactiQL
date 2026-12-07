import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';
import { Locale } from '../providers/providers';

// sight.tsx with the advice applied: the provider above the component that starts the
// query, or the value passed as a prop.
function Note({ todo, locale }: { todo: Todo; locale: string }) {
  return <i>{todo.note({ locale })}</i>;
}
function Layout({ header }: { header: ReactNode }) {
  return <Locale value="fr"><header>{header}</header></Locale>;
}
export function PropOfLayout() {
  const todo = startQuery().todo({ id: 't1' });
  return <Layout header={todo && <Note todo={todo} locale="fr" />} />;
}

export const Current = createContext<Todo | null>(null);
function Reader() {
  const todo = useContext(Current);
  return <i>{todo?.note({ locale: useContext(Locale) })}</i>;
}
export function InsideDataProvider() {
  return <Locale value="fr"><Starter /></Locale>;
}
function Starter() {
  const todo = startQuery().todo({ id: 't1' });
  return <Current value={todo}><Reader /><Locale value="de"><b>elsewhere</b></Locale></Current>;
}
