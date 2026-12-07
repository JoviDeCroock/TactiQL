import { useContext } from 'react';
import { startQuery, type Todo } from '../../graphql';
import { Locale } from './providers';

function Note({ todo }: { todo: Todo }) {
  return <i>{todo.note({ locale: useContext(Locale) })}</i>;
}

// A provider above the component that starts the query, or around something else.
function Layout({ children }: { children: unknown }) {
  return <section><Locale value="de"><b>header</b></Locale>{children}</section>;
}
export function Above() {
  return <Locale value="fr"><Inner /></Locale>;
}
function Inner() {
  const todo = startQuery().todo({ id: 't1' });
  return <Layout>{todo && <Note todo={todo} />}</Layout>;
}
