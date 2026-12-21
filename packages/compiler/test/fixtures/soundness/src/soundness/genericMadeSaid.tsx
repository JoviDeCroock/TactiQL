import { startQuery } from '../graphql';

declare function sendMade(value: unknown): void;

// A function handed to a function of the project at a parameter that returns one of its type parameters (`make: () =>
// T`): what the function returns is the data where the body calls it (`make()`), as data handed at `x: T` is. Each of
// these hands it whole where every field is read, or to a place typed to take anything: said (TACTIQL1351, TACTIQL1352).
function madeKeys<T extends object>(make: () => T) {
  return Object.keys(make()).join();
}
function madeEntries<T extends object>(make: () => T) {
  return Object.entries(make()).length;
}
function madeForIn<T extends object>(make: () => T) {
  let keys = '';
  for (const key in make()) keys += key;
  return keys;
}
function madeJson<T>(make: () => T) {
  return JSON.stringify(make());
}
function madeKept<T extends object>(make: () => T) {
  const made = make();
  return Object.keys(made).join();
}
function madeSent<T>(make: () => T) {
  sendMade(make());
}
async function madeAwaited<T>(make: () => Promise<T>) {
  return JSON.stringify(await make());
}
function madeByMethod<T>(source: { make: () => T }) {
  return JSON.stringify(source.make());
}
function madeInner<T>(make: () => T) {
  return JSON.stringify(make());
}
function madeOuter<T>(make: () => T) {
  return madeInner(make);
}
function madeList<T>(make: () => readonly T[]) {
  return JSON.stringify(make());
}

export function MadeKeys() {
  const todo = startQuery().todos({ limit: 101 })[0]!;
  return <p>{madeKeys(() => todo)}</p>;
}
export function MadeEntries() {
  const todo = startQuery().todos({ limit: 102 })[0]!;
  return <p>{madeEntries(() => todo)}</p>;
}
export function MadeForIn() {
  const todo = startQuery().todos({ limit: 103 })[0]!;
  return <p>{madeForIn(() => todo)}</p>;
}
export function MadeJson() {
  const todo = startQuery().todos({ limit: 104 })[0]!;
  return <p>{madeJson(() => todo)}</p>;
}
export function MadeKept() {
  const todo = startQuery().todos({ limit: 105 })[0]!;
  return <p>{madeKept(() => todo)}</p>;
}
export function MadeSent() {
  const todo = startQuery().todos({ limit: 106 })[0]!;
  madeSent(() => todo);
  return <p>{todo.text}</p>;
}
export function MadeAwaited() {
  const todo = startQuery().todos({ limit: 107 })[0]!;
  void madeAwaited(async () => todo);
  return <p>{todo.text}</p>;
}
export function MadeByMethod() {
  const todo = startQuery().todos({ limit: 108 })[0]!;
  return <p>{madeByMethod({ make: () => todo })}</p>;
}
export function MadeTwoUp() {
  const todo = startQuery().todos({ limit: 109 })[0]!;
  return <p>{madeOuter(() => todo)}</p>;
}
export function MadeList() {
  const todos = startQuery().todos({ limit: 110 });
  return <p>{madeList(() => todos)}</p>;
}

// A const holding the function, and a callee that may be either of two.
const madeArrow = <T,>(make: () => T) => JSON.stringify(make());
export function MadeArrow() {
  const todo = startQuery().todos({ limit: 113 })[0]!;
  return <p>{madeArrow(() => todo)}</p>;
}
export function MadeEither({ flag }: { flag: boolean }) {
  const todo = startQuery().todos({ limit: 114 })[0]!;
  const run = flag ? madeJson : madeInner;
  return <p>{run(() => todo)}</p>;
}
