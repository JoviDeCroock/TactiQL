import { startQuery } from '../graphql';

// A generic helper that puts the data where the call cannot follow it, or beside other values: said at the call or the store.

const kept: unknown[] = [];
function keepInLiteral<T>(xs: readonly T[]) {
  const box = [kept];
  box[0]!.push(xs[0]);
}
export function LiteralHolder() {
  keepInLiteral(startQuery().todos({ limit: 2 }));
  return (kept[0] as { text: string }).text;
}
function keepInWrapper<T>(row: T) {
  const box = { kept };
  box.kept.push(row);
}
export function WrapperHolder() {
  keepInWrapper(startQuery().todo({ id: 'a' })!);
  return (kept[0] as { text: string }).text;
}
class Reader {
  kept: unknown;
  save<T>(xs: readonly T[]) {
    this.kept = xs[0];
  }
}
export function OnThis() {
  const reader = new Reader();
  reader.save(startQuery().todos({ limit: 2 }));
  return (reader.kept as { text: string }).text;
}
function viaGetter<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => ({ get row() { return x; } }).row[key]);
}
export function Getter() {
  return viaGetter(startQuery().todos({ limit: 2 }), 'text');
}
function spreadIn<T, K extends keyof T>(xs: readonly T[], key: K) {
  return xs.map((x) => x[key]);
}
export function SpreadArguments() {
  const args = [startQuery().todos({ limit: 2 }), 'text'] as const;
  return spreadIn(...args);
}
const cached = startQuery().todo({ id: 'cached' })!;
function together<T>(xs: readonly T[]) {
  return [...xs, cached as T];
}
export function Beside() {
  return together(startQuery().todos({ limit: 2 })).map((x) => x.text);
}
