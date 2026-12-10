import { lazy } from 'react';
import { Later, startQuery } from '../graphql';

const Comments = lazy(() => import('./lazyComments'));

/** <Later> around a lazy component: its code and its data come together, the part. */
export function LazyLater({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Later pending="…"><Comments todo={todo} /></Later></article>;
}

/** lazy() alone makes no part: what the component reads comes with the rest. */
export function LazyAlone({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1><Comments todo={todo} /></article>;
}
