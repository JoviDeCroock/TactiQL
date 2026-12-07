import { startQuery } from '../../graphql';
import { todoById } from '../../queries';

/** No 'use client' anywhere on the way from the page: a server component, which has no hooks. */
export function LiveTitle({ id }: { id: string }) {
  return <h1>{startQuery(todoById, id)?.text}</h1>;
}
