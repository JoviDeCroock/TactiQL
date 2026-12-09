import { startQuery, type Todo } from '../graphql';
import { useMemo, useRef, useState } from './hooks';
import { keptAuthor, keptDone, keptFilled, keptSingleton, keptText } from './keptFnValues';

// A Map written out here and only read: the entry of the key, or of each key its type allows, or of every key.
const byName = new Map([['text', keptText], ['done', keptDone]] as const);
const byString = new Map<string, (todo: Todo) => string>([['text', keptText], ['author', keptAuthor]]);
export function MapLiteral() {
  return byName.get('done')!(startQuery().todos({ limit: 1 })[0]!);
}
export function MapUnion(kind: 'text' | 'done') {
  return byName.get(kind)!(startQuery().todos({ limit: 2 })[0]!);
}
export function MapAnyKey(kind: string) {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  return byName.has(kind as 'text') ? 'known' : byString.get(kind)?.(todo) ?? 'none';
}

// A ref: what it is made with, and each function assigned to `.current`.
export function Ref() {
  const ref = useRef(keptDone);
  return ref.current(startQuery().todos({ limit: 4 })[0]!);
}
export function RefSet(done: boolean) {
  const ref = useRef(keptText);
  if (done) ref.current = keptDone;
  return ref.current(startQuery().todos({ limit: 5 })[0]!);
}

// State: what its initializer returns, and what each call of its setter sets.
export function State() {
  const [render] = useState(() => keptDone);
  return render(startQuery().todos({ limit: 6 })[0]!);
}
export function StateSet(author: boolean) {
  const [render, setRender] = useState(() => keptText);
  const todo = startQuery().todos({ limit: 7 })[0]!;
  if (author) setRender(() => keptAuthor);
  return render(todo);
}

// A getter: what it returns, of an instance made here or of any value of its class.
class KeptHolder {
  get show() {
    return keptDone;
  }
}
export function Getter() {
  return new KeptHolder().show(startQuery().todos({ limit: 8 })[0]!);
}
export function GetterByType() {
  const holder = useMemo(() => new KeptHolder(), []);
  return holder.show(startQuery().todos({ limit: 9 })[0]!);
}

// An object of another module, and one a third module fills in (keptFnFiller.ts).
export function Singleton() {
  return keptSingleton.other(startQuery().todos({ limit: 10 })[0]!);
}
export function Filled() {
  return keptFilled.show(startQuery().todos({ limit: 11 })[0]!);
}

// A computed key in a pattern: what the key picks.
const renders = { text: keptText, done: keptDone };
export function Destructured(kind: 'text' | 'done') {
  const todo = startQuery().todos({ limit: 12 })[0]!;
  const { [kind]: render } = renders;
  return render(todo);
}
