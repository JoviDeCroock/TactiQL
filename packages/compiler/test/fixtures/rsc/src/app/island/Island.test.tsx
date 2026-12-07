import { startQuery } from '../../graphql';
import { todoById } from '../../queries';

/** A test renders client components; nothing imports it, and it is no route. */
export function Probe() {
  return startQuery(todoById, '1')?.text;
}
