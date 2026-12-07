import { startQuery as load } from '../../graphql';
import { todoById } from '../../queries';

/** Imported from a client module and from a server one: checked as both. */
export function Shared({ id }: { id: string }) {
  return <p>{load(todoById, id)?.tags.length}</p>;
}
