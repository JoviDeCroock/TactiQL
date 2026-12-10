import { startQuery } from '../graphql';

// QA9: a call between the query start and a hoisted value that may throw (`1n / n`) has to run first, whichever function
// the callee is: not the one the checker names for a value.
function qaCheck(n: bigint): void {
  if (n === 0n) throw new Error('zero input');
}
function qaQuiet(n: bigint): void {
  void n;
}
function qaQuieter(n: bigint): void {
  void n;
}

// A `let` another function writes: the checker names the function it was declared with (qaQuiet).
let qaSwapped = qaQuiet;
export function qaSwap() {
  qaSwapped = qaCheck;
}
export function Reassigned(n: bigint) {
  const q = startQuery();
  qaSwapped(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

// A parameter: any function its callers pass.
function qaApplyThen(fn: (n: bigint) => void, n: bigint) {
  const q = startQuery();
  fn(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
export function Passed(n: bigint) {
  return qaApplyThen(qaCheck, n);
}

// Either of two functions, neither of which throws: the value is evaluated where the query starts.
export function EitherQuiet(flag: boolean, n: bigint) {
  const run = flag ? qaQuiet : qaQuieter;
  const q = startQuery();
  run(n);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
