import { startQuery, type Todo } from '../graphql';

// An abstract method nothing of the project implements: what runs is out of sight.
abstract class Lonely {
  abstract sketch(todo: Todo): unknown;
}

export function Unimplemented(lonely: Lonely) {
  return lonely.sketch(startQuery().todos({ limit: 1 })[0]!);
}

// An override that writes what a query's argument was computed from (was: caught only at the read).
interface Item {
  n: number;
}
class Holder {
  change(_value: Item) {}
}
class Changer extends Holder {
  override change(value: Item) {
    value.n++;
  }
}
export function makeChanger(): Holder {
  return new Changer();
}

export function OverrideWrites(p: { holder: Holder; n: number }) {
  const q = startQuery();
  p.holder.change(p);
  return q.todos({ limit: p.n }).length;
}
