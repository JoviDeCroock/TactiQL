import { startQuery } from '../graphql';

// Generic wrappers around a function the app passes. One hands its rest arguments on whole (`debounce`): what the
// function reads is selected, typed or generic (`show`), and nothing is said; a generic one that keeps its argument
// outside (`keep`) is said where it keeps it. One returns a function that takes its argument by the
// wrapper's type parameter and keys the wrapper's cache with it (`memo`), handed to map: what the typed function reads.

function debounce<TArgs extends unknown[]>(func: (...args: TArgs) => unknown, delay = 10) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: TArgs) => {
    clearTimeout(timer);
    timer = setTimeout(() => func(...args), delay);
  };
}
export function Debounced() {
  const log = debounce((todo: { text: string }) => console.log(todo.text));
  const [first] = startQuery().todos({ limit: 2 });
  log(first!);
  return first!.id;
}
function memo<T, R>(fn: (arg: T) => R): (arg: T) => R {
  const cache = new Map<T, R>();
  return (arg: T) => {
    if (!cache.has(arg)) cache.set(arg, fn(arg));
    return cache.get(arg)!;
  };
}
export function MemoOverMap() {
  const textOf = memo((todo: { text: string }) => todo.text);
  return startQuery().todos({ limit: 2 }).map(textOf);
}
function show<T extends { text: string }>(todo: T) {
  console.log(todo.text);
}
export function DebouncedGeneric() {
  const log = debounce(show);
  const [first] = startQuery().todos({ limit: 2 });
  log(first!);
  return first!.id;
}
const kept: unknown[] = [];
function keep<T>(item: T) {
  kept.push(item);
}
export function DebouncedKeep() {
  const log = debounce(keep);
  const [first] = startQuery().todos({ limit: 2 });
  log(first!);
  return first!.id;
}
