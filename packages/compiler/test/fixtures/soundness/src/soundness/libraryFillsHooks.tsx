import { useEffect, useMemo, useRef, useState } from 'react';
import { createBox, type Boxed } from 'box-package';
import Keyed from 'keyed-search';
import { startQuery, type Todo } from '../graphql';

// A package's object kept by React for the component (`useMemo`, `useRef`, `useState`) and never let out of it is the
// same binding as a const: what is put into it, through `ref.current` or the state too, is followed to its reads.
export function Memoized() {
  const rows = startQuery().todos({ limit: 1 });
  const box = useMemo(() => createBox(rows), [rows]);
  box.add(startQuery().todos({ limit: 2 })[0]!);
  return box.first().done;
}
export function MemoizedKeys(query: string) {
  const rows = startQuery().todos({ limit: 1 });
  const index = useMemo(() => new Keyed(rows, { keys: ['text'] }), [rows]);
  index.add(startQuery().todos({ limit: 3 })[0]!);
  return index.search(query).map((result) => result.item.done);
}
export function InRef(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 1 }), { keys: ['text'] });
  const ref = useRef(index);
  ref.current.add(startQuery().todos({ limit: 4 })[0]!);
  return index.search(query).map((result) => result.item.done);
}
export function InState(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 1 }), { keys: ['text'] });
  const [kept] = useState(index);
  kept.add(startQuery().todos({ limit: 5 })[0]!);
  return index.search(query).map((result) => result.item.done);
}
// Kept and read, nothing put in: as a const.
export function KeptOnly(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 6 }), { keys: ['text'] });
  const ref = useRef(index);
  const [kept] = useState(index);
  return [...ref.current.search(query), ...kept.search(query)].map((result) => result.item.done);
}
// A list of a hook's dependencies is compared, never read through.
export function InEffect() {
  const box = createBox(startQuery().todos({ limit: 1 }));
  const row = startQuery().todos({ limit: 7 })[0]!;
  useEffect(() => { box.add(row); }, [box, row]);
  return box.first().done;
}
export function AssignedOnce() {
  let box: Boxed<Todo> | undefined;
  box = createBox(startQuery().todos({ limit: 1 }));
  box.add(startQuery().todos({ limit: 8 })[0]!);
  return box.first().done;
}
// Another object put in its place (the state's setter, `ref.current` set) leaves this one holding what it did; a ref handed
// on may be given data where it goes, said where what it holds is read.
export function StateSet(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 9 }), { keys: ['text'] });
  const [kept, setKept] = useState(index);
  setKept(new Keyed(startQuery().todos({ limit: 10 }), { keys: ['text'] }));
  return kept.search(query).map((result) => result.item.done);
}
export function RefSet(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 11 }), { keys: ['text'] });
  const ref = useRef(index);
  ref.current = new Keyed(startQuery().todos({ limit: 12 }), { keys: ['text'] });
  return index.search(query).map((result) => result.item.done);
}
declare function keepRef(ref: { current: Keyed<Todo> }): void;
export function RefHanded(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 13 }), { keys: ['text'] });
  const ref = useRef(index);
  keepRef(ref);
  return index.search(query).map((result) => result.item.done);
}
// Returned after a test (`&&`, `||`, `??`): returned, said as one returned, not as one handed to a call.
export function RefReturned(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 14 }), { keys: ['text'] });
  const ref = useRef(index);
  return index.search(query)[0]?.item.done && ref.current;
}
export function StateReturned(query: string) {
  const index = new Keyed(startQuery().todos({ limit: 15 }), { keys: ['text'] });
  const [kept] = useState(index);
  return index.search(query)[0]?.item.done || kept;
}
