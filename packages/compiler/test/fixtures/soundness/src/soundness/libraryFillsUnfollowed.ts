import { createBox, type Boxed } from 'box-package';
import { startQuery, type Todo } from '../graphql';

// Rows put into a package's object the compiler does not follow to where it is read (a parameter, a property, what a
// function of the project returns, one of two picked by a condition): said where they are put in, as a property set is.

function fillAndRead(box: Boxed<Todo>) {
  box.add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function InlineToHelper() {
  return fillAndRead(createBox(startQuery().todos({ limit: 2 })));
}
export function FromProps(props: { box: Boxed<Todo> }) {
  props.box.add(startQuery().todos({ limit: 6 })[0]!);
  return props.box.first().done;
}
function makeBox(rows: readonly Todo[]) {
  return createBox(rows);
}
export function Wrapped() {
  const box = makeBox(startQuery().todos({ limit: 2 }));
  box.add(startQuery().todos({ limit: 7 })[0]!);
  return box.first().done;
}
export function Picked(flag: boolean) {
  const box = flag ? createBox(startQuery().todos({ limit: 2 })) : createBox(startQuery().todos({ limit: 3 }));
  box.add(startQuery().todos({ limit: 8 })[0]!);
  return box.first().done;
}
