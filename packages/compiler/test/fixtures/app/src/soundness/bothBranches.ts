import { startQuery } from '../graphql';

// `text` is read whether or not `short` holds, so it needs no @include.
export function title(short: boolean) {
  const todo = startQuery().todo({ id: '1' });
  return short ? todo?.text.slice(0, 10) : todo?.text;
}
