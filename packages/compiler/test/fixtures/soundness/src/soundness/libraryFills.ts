import * as boxes from 'box-package';
import { createBox, type Boxed } from 'box-package';
import { startQuery } from '../graphql';

// A package's object made of rows and held in a const is filled through its methods that take what it holds: a read off
// it selects on every query whose rows are put in, in a branch, a loop or a function that runs later too. Where it leaves
// sight (returned, or handed to a function that puts other data in), or is given rows some other way than as what it
// holds (a getter, a group of it, a list it gives back, a package's function), what is read off it is said. A callback
// it calls with its rows reads them.

export function AddedLater(flag: boolean) {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const [other] = startQuery().todos({ limit: 5 });
  if (flag) box.add(other!);
  return box.first().done;
}
export function AddedInLoop() {
  const box = new boxes.Box(startQuery().todos({ limit: 2 }));
  for (const row of startQuery().todos({ limit: 6 })) box.add(row);
  return box.first().text;
}
export function ResetLater() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const onReload = () => box.reset(startQuery().todos({ limit: 7 }));
  onReload();
  return box.all().map((todo) => todo.done);
}
function make() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  return box;
}
export function Returned() {
  const box = make();
  const [other] = startQuery().todos({ limit: 5 });
  box.add(other!);
  return box.first().done;
}
function addTo<T>(target: Boxed<T>, item: T) {
  target.add(item);
}
export function HandedOn() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const [other] = startQuery().todos({ limit: 5 });
  addTo(box, other!);
  return box.first().done;
}
function resetTo(target: Boxed<{ done: boolean }>, rows: readonly { done: boolean }[]) {
  target.reset(rows);
}
export function ResetInHelper() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  resetTo(box, startQuery().todos({ limit: 5 }));
  return box.first().done;
}
export function Visited() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  box.add(startQuery().todos({ limit: 5 })[0]!);
  const texts: string[] = [];
  box.each((todo) => texts.push(todo.text));
  return texts;
}

// Put in some other way: through a getter, a part of it, a list it gives back, or a package's function.
export function FromGetter() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const other = startQuery().todos({ limit: 5 });
  box.from(() => other);
  return box.first().done;
}
export function IntoGroup() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  box.group().add(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function IntoList() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  const rows = box.all();
  rows.push(startQuery().todos({ limit: 5 })[0]!);
  return box.first().done;
}
export function AddedAll() {
  const box = createBox(startQuery().todos({ limit: 2 }));
  boxes.addAll(box, startQuery().todos({ limit: 5 }));
  return box.first().done;
}

// A row put in at a method's own type parameter, constrained to what the object holds.
export function AddedAsNamed() {
  const index = new boxes.Indexed(startQuery().todos({ limit: 18 }));
  index.addNamed(startQuery().todos({ limit: 19 })[0]!);
  return index.first().done;
}

// Given data another way in the function that makes it, and read where that returns it: said there, with what to do of
// its reason (put the data in where it is read), not of the place it is lost (a value that comes from no query).
function givenOther() {
  const box = createBox(startQuery().todos({ limit: 20 }));
  const other = startQuery().todos({ limit: 21 });
  box.from(() => other);
  return box;
}
export function GivenElsewhere() {
  const box = givenOther();
  return box.first().done;
}
