import { startQuery, type Todo } from '../graphql';

function pick(props: { cb: (t: Todo) => string }) {
  return props.cb(startQuery().todos({ limit: 1 })[0]!);
}

declare function makeHandlers(): { cb: (t: Todo) => string };

// What the compiler cannot see into: a computed key, an object from out of sight, a getter that branches.
export function UnknownKey(key: string) {
  return pick({ cb: (t) => t.text, [key]: (t: Todo) => t.id } as { cb: (t: Todo) => string });
}

export function OutOfSight() {
  return pick(makeHandlers());
}

export function SpreadOutOfSight() {
  return pick({ ...makeHandlers() });
}
