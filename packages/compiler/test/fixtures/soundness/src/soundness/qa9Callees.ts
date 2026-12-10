import { startQuery, type Todo } from '../graphql';

// A name that holds a value runs every function the value may be: a pattern's binding, a helper that writes into a
// const object.
const qaMakeText = () => (todo: Todo) => todo.text;
const qaMakeDone = () => (todo: Todo) => String(todo.done);

export function Destructured(flag: boolean) {
  const { make } = flag ? { make: qaMakeText } : { make: qaMakeDone };
  return make()(startQuery().todos({ limit: 1 })[0]!);
}

type QaHeldRead = (todo: Todo) => string;
const qaHolder: { qaHeld: QaHeldRead } = { qaHeld: (todo) => todo.text };
const qaSetHeldDone = (held: { qaHeld: QaHeldRead }) => {
  held.qaHeld = (todo) => String(todo.done);
};
const qaKeepHeld = (held: { qaHeld: QaHeldRead }) => {
  void held;
};
export function WrittenByHelper(flag: boolean) {
  const change = flag ? qaKeepHeld : qaSetHeldDone;
  change(qaHolder);
  return qaHolder.qaHeld(startQuery().todos({ limit: 3 })[0]!);
}
