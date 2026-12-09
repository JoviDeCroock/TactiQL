import { startQuery, type Todo } from '../graphql';
import { useEffect, useRef, useState } from './hooks';
import { keptDone, keptText } from './keptFnValues';

// A Map this module adds to.
const growing = new Map<string, (todo: Todo) => string>([['text', keptText]]);
export function MapChanged(kind: string) {
  growing.set('done', keptDone);
  return growing.get(kind)!(startQuery().todos({ limit: 1 })[0]!);
}

// A ref handed to a function, which may set it.
declare function keepRef(ref: { current: unknown }): void;
export function RefHandedOn() {
  const ref = useRef(keptText);
  keepRef(ref);
  return ref.current(startQuery().todos({ limit: 2 })[0]!);
}

// A setter handed on, and one given a function the compiler does not see the returns of.
declare function keepSetter(set: (value: (todo: Todo) => string) => void): void;
export function SetterHandedOn() {
  const [render, setRender] = useState(() => keptText);
  useEffect(() => keepSetter(setRender), []);
  return render(startQuery().todos({ limit: 3 })[0]!);
}
declare function pickUpdate(): () => (todo: Todo) => string;
export function SetterGivenFunction() {
  const [render, setRender] = useState(() => keptText);
  useEffect(() => setRender(pickUpdate()), []);
  return render(startQuery().todos({ limit: 4 })[0]!);
}
