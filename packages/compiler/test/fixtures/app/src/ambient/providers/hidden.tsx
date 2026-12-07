import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';

export const Detailed = createContext(false);

function Layout({ children }: { children: ReactNode }) {
  return <Detailed value={true}>{children}</Detailed>;
}
// Picked by a key at run time: the compiler cannot see which component renders the children.
const layouts: Record<string, (props: { children: ReactNode }) => JSX.Element> = { main: Layout };

function Note({ todo }: { todo: Todo }) {
  return <i>{useContext(Detailed) ? todo.text : 'brief'}</i>;
}

export function Hidden({ layout }: { layout: string }) {
  const todo = startQuery().todo({ id: 't1' });
  const Shell = layouts[layout]!;
  return <Shell>{todo && <Note todo={todo} />}</Shell>;
}
