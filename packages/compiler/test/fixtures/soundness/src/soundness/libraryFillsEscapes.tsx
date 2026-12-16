import { useRef } from 'react';
import { Box, createBox, keep, openBox } from 'box-package';
import { startQuery, type Todo } from '../graphql';

// A package's object a function makes, reached another way than a method called on what holds it (a method taken off
// it, by key, its own list changed in place, a copy of it, handed to code that keeps it or gives it back, held in a list,
// a callback given its list): what is read off it is said. Held in a `let`, made with `await` or `Reflect.construct`, an
// optional method, two objects made of one list, a ref filled through `current`: followed, selected on each query's rows.

export function Destructured() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const { add } = box;
  add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function ByKey() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  box['add'](startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function Bound() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const add = box.add.bind(box);
  add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function ItemsPushed() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  box.items.push(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function Copied() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const copy = { ...box };
  copy.add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function InRef() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const ref = useRef(box);
  ref.current.add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function Kept() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  keep(box).add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function Listed() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const boxes = [box];
  boxes[0]!.add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function Edited() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const [other] = startQuery().todos({ limit: 5 });
  box.update((items) => { items.push(other!); });
  return box.first().done;
}

export function Reassignable() {
  let box = createBox(startQuery().todos({ limit: 2 }));
  box.add(startQuery().todos({ limit: 6 })[0]!);
  return box.first().done;
}
export async function Awaited() {
  const box = await openBox(startQuery().todos({ limit: 2 }));
  box.add(startQuery().todos({ limit: 6 })[0]!);
  return box.first().done;
}
export function Optional() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  box.addLater?.(startQuery().todos({ limit: 6 })[0]!);
  return box.first().done;
}
export function SharedList() {
  const list = [...startQuery().todos({ limit: 2 })];
  const first = createBox(list);
  const second = createBox(list);
  second.add(startQuery().todos({ limit: 6 })[0]!);
  return first.first().done;
}
export function Reflected() {
  const box = Reflect.construct(Box, [startQuery().todos({ limit: 2 })]) as Box<Todo>;
  box.add(startQuery().todos({ limit: 6 })[0]!);
  return box.first().done;
}
