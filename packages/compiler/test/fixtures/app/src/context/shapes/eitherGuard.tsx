import { createContext, useContext } from 'react';
import { startQuery, type User } from '../../graphql';

// Narrowed with a type guard: the compiler does not follow data into one (either.tsx narrows with typeof).
type Session = { viewer: User | null };
const Status = createContext<Session | string>('signed out');

function isSession(value: Session | string): value is Session {
  return typeof value === 'object';
}
function ByGuard() {
  const status = useContext(Status);
  return <i>{isSession(status) && status.viewer?.id}</i>;
}

export function Guarded() {
  const query = startQuery();
  return <Status value={{ viewer: query.viewer }}><ByGuard /></Status>;
}
