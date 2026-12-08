import { startQuery } from '../../graphql';
import { todoById } from '../../queries';

/** The server calls this one: hook-free. */
export const label = () => 'Server label';

/** Only the client island renders this one: its hook is fine. */
export function ClientPanel({ id }: { id: string }) {
  return <p>{startQuery(todoById, id)?.text}</p>;
}

/** The server renders this one through `section()`: its hook is reported. */
export function Deep({ id }: { id: string }) {
  return <p>{startQuery(todoById, id)?.done ? 'done' : 'open'}</p>;
}

/** Passed around as a value: the compiler cannot tell where it renders, so it says nothing. */
export function Passed({ id }: { id: string }) {
  return <p>{startQuery(todoById, id)?.tags.length}</p>;
}
