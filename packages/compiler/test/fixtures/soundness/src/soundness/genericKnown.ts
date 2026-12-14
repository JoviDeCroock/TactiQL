import { startQuery } from '../graphql';

// Known forms of generic helpers: a curried prop handed to map, a generic callback written in the call, keys given as
// rest arguments or a list, rows given as rest arguments: selected. A memoizing wrapper whose rest arguments the
// compiler does not follow: said at the call.

function prop<K extends PropertyKey>(key: K) {
  return <T extends Record<K, unknown>>(x: T) => x[key];
}
export function Prop() {
  return startQuery().todos({ limit: 2 }).map(prop('text'));
}
export function WrittenGeneric() {
  return startQuery().todos({ limit: 2 }).map(<T extends { text: string }>(x: T) => x.text);
}
function pluckAll<T, K extends keyof T>(xs: readonly T[], ...keys: K[]) {
  return xs.map((x) => keys.map((key) => x[key]));
}
export function RestKeys() {
  return pluckAll(startQuery().todos({ limit: 2 }), 'text', 'done');
}
function pickMany<T, K extends keyof T>(row: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, row[key]])) as Pick<T, K>;
}
export function PickMany() {
  const todo = startQuery().todo({ id: 'a' })!;
  return pickMany(todo, ['text', 'done']).text;
}
function restItems<T, K extends keyof T>(key: K, ...items: T[]) {
  return items.map((x) => x[key]);
}
export function RestItems() {
  return restItems('text', startQuery().todo({ id: 'a' })!);
}
function pick<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => x[key]);
}
function memo<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | undefined;
  return (...args) => {
    if (last && args.every((v, i) => v === last!.args[i])) return last.result;
    const result = fn(...args);
    last = { args, result };
    return result;
  };
}
const memoPick = memo(pick);
export function Memo() {
  return memoPick(startQuery().todos({ limit: 2 }), 'text');
}
export function RestSpread() {
  return restItems('text', ...startQuery().todos({ limit: 3 }));
}
