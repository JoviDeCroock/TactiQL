import { startQuery } from '../graphql';

// QA10: library calls, and functions declared without code, between the query start and a hoisted value that may throw
// (`1n / n`). Hoisted, the value runs where the query starts, before the call: JsonBefore('not json', 0n) throws a
// RangeError there where the source throws a SyntaxError, and a `never` function that leaves by throwing (Next's
// redirect(), notFound()) would not get to leave.
declare function qaFail(message: string): never;
declare function qaAssert(value: unknown): asserts value;
declare class QaBox {
  get value(): number;
}

export function JsonBefore(raw: string, n: bigint) {
  const q = startQuery();
  const data = JSON.parse(raw) as { done: boolean };
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length + Number(data.done);
}
export function CloneBefore(value: unknown, n: bigint) {
  const q = startQuery();
  const copy = structuredClone(value);
  return [copy, q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length];
}
export function NewUrlBefore(raw: string, n: bigint) {
  const q = startQuery();
  const url = new URL(raw);
  return [url.host, q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length];
}
export function AtBefore(ids: readonly string[], n: bigint) {
  const q = startQuery();
  const first = ids.at(0)!.length;
  return first + q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
export function NeverBefore(flag: boolean, n: bigint) {
  const q = startQuery();
  if (flag) qaFail('no');
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
export function AssertBefore(value: unknown, n: bigint) {
  const q = startQuery();
  qaAssert(value);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
export function GetterBefore(box: QaBox, n: bigint) {
  const q = startQuery();
  const v = box.value;
  return v + q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
export function IndexBefore(ids: readonly string[], n: bigint) {
  const q = startQuery();
  const first = ids[0].length;
  return first + q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
// Cannot throw: Math.max of numbers, Array.isArray, Number.isInteger, Object.is.
export function QuietBefore(a: number, list: unknown, n: bigint) {
  const q = startQuery();
  const top = Math.max(a, 2) + (Array.isArray(list) && Number.isInteger(a) && Object.is(a, list) ? 1 : 0);
  return top + q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
