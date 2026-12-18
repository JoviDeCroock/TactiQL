import { startQuery } from '../graphql';

// Values that can throw, hoisted where the query starts: each only runs where the guards
// of its read hold, however it is written. Table: Template<how the value is interpolated>,
// Divide<bigint operator with a literal>, In<how the `in` guard is made safe>, and exits
// before the read that a hoisted value may run ahead of.
type X = { x: string | symbol };

export function TemplateDot(p: X, flag: boolean) {
  const q = startQuery();
  return typeof p.x === 'string' && q.todos({ limit: `${p.x}`.length }).length;
}

export function TemplateBracket(p: X, flag: boolean) {
  const q = startQuery();
  return typeof p['x'] === 'string' && q.todos({ limit: `${p['x']}`.length }).length;
}

export function TemplateConditional(p: X, flag: boolean) {
  const q = startQuery();
  return typeof p.x === 'string' && q.todos({ limit: `${flag ? p.x : 'ok'}`.length }).length;
}

export function TemplateNullish(p: X, flag: boolean) {
  const q = startQuery();
  return typeof p.x === 'string' && q.todos({ limit: `${p.x ?? 'ok'}`.length }).length;
}

export function TemplateOr(p: X, flag: boolean) {
  const q = startQuery();
  return typeof p.x === 'string' && q.todos({ limit: `${flag && p.x}`.length }).length;
}

export function TemplateComma(p: X, flag: boolean) {
  const q = startQuery();
  // @ts-expect-error: a comma expression, on purpose
  return typeof p.x === 'string' && q.todos({ limit: `${(flag, p.x)}`.length }).length;
}

export function TemplateNested(p: X, flag: boolean) {
  const q = startQuery();
  return typeof p.x === 'string' && q.todos({ limit: `${`${p.x}`}`.length }).length;
}

// In a loop, whose guards cannot be hoisted: only a value that cannot throw compiles.
export function DivideLiteral(n: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n / 2n > 0n ? 1 : 2 }).length;
}

export function RemainderLiteral(n: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n % 3n > 0n ? 1 : 2 }).length;
}

export function PowerLiteral(n: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n ** 2n > 1n ? 1 : 2 }).length;
}

export function DivideParenthesized(n: bigint) {
  const q = startQuery();
  for (let i = 0; i < 1; i++) return q.todos({ limit: n / (2n) > 0n ? 1 : 2 }).length;
}

type O = { o: { n: number } | number };

export function InAfterTypeof(p: O, n: bigint) {
  const q = startQuery();
  return typeof p.o === 'object' && 'n' in p.o && q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function InOnObject(p: { o: { n?: number } }, n: bigint) {
  const q = startQuery();
  return 'n' in p.o && q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function InAfterTruthyTypeof(p: { o: { n: number } | null }, n: bigint) {
  const q = startQuery();
  return p.o && typeof p.o === 'object' && 'n' in p.o && q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

function check(n: bigint) {
  if (n === 0n) throw new Error('zero input');
}

function quiet(n: bigint) {
  return n + 1n;
}

// An exit of its own (`if (...) throw`) is a guard; a call that cannot throw is no exit.
export function ThrowsBefore(n: bigint) {
  const q = startQuery();
  if (n === 0n) throw new Error('zero input');
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function QuietCallBefore(n: bigint) {
  const q = startQuery();
  quiet(n);
  Math.max(1, 2);
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}

export function CheckedBefore(n: bigint) {
  check(n);
  const q = startQuery();
  return q.todos({ limit: 1n / n > 0n ? 1 : 2 }).length;
}
