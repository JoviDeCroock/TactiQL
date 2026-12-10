import { startQuery } from '../graphql';

// A component loaded lazily that is given an id and starts its own query (lazyAdvice.tsx).
export default function LazyById({ id }: { id: string }) {
  return <p>{startQuery().todo({ id })?.text ?? 'none'}</p>;
}
