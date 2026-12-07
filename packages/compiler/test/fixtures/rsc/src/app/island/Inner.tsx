import { startQuery } from '../../graphql';
import { todoById } from '../../queries';

/** Imported only from a 'use client' module: a client component, hooks and all. */
export function Inner({ id }: { id: string }) {
  return <p>{startQuery(todoById, id)?.done ? 'done' : 'open'}</p>;
}
