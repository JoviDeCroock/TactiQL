import { startQuery } from '../graphql';

// A key a generic helper takes from its default, known where it is written: selected, not TACTIQL1013.

function byDefault<T, K extends keyof T>(xs: readonly T[], key: K = 'text' as K) {
  return xs.map((x) => x[key]);
}
export function ExplicitUndefined() {
  return byDefault(startQuery().todos({ limit: 2 }), undefined);
}
export function MaybeUndefined({ flag }: { flag: boolean }) {
  const key: 'done' | undefined = flag ? 'done' : undefined;
  return byDefault(startQuery().todos({ limit: 2 }), key);
}
function byOther<T, K extends keyof T>(xs: readonly T[], first: K, key: K = first) {
  return xs.map((x) => x[key]);
}
export function OtherParameter() {
  return byOther(startQuery().todos({ limit: 2 }), 'text');
}
function delegates<T>(xs: readonly T[]) {
  return byDefault(xs);
}
export function Delegated() {
  return delegates(startQuery().todos({ limit: 2 }));
}
function overloaded<T, K extends keyof T>(xs: readonly T[], key: K): T[K][];
function overloaded<T, K extends keyof T>(xs: readonly T[], first: K, second: K): T[K][];
function overloaded<T, K extends keyof T>(xs: readonly T[], first: K, second?: K) {
  return second === undefined ? xs.map((x) => x[first]) : xs.map((x) => x[second]);
}
export function Overload() {
  return [overloaded(startQuery().todos({ limit: 2 }), 'done'), overloaded(startQuery().todos({ limit: 3 }), 'done', 'text')];
}
