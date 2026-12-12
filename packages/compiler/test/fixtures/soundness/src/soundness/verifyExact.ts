import { startQuery, type Query, type Todo } from '../graphql';

// The development check is exact: each read with hoisted arguments is checked against
// the values its own data was fetched with, however it is written, and nothing else.

// A copy of the data is not checked, and leaves nothing for the next read.
function details(todo: Todo, first: number, direct: boolean) {
  if (direct) {
    const copy = { ...todo };
    return copy.comments({ first });
  }
  return (todo.comments)({ first });
}

export function CopyThenParenthesized(n: number, m: number) {
  const a = startQuery().todo({ id: '1' })!;
  const b = startQuery().todo({ id: '1' })!;
  return [details(a, n, true).length, details(b, m, false).length];
}

function useData(n: number, direct: boolean) {
  const q = startQuery();
  if (direct) {
    const copy = { ...q };
    return copy.todos({ limit: n });
  }
  return (q.todos)({ limit: n });
}

export function HookCopyThenParenthesized(n: number, m: number) {
  return [useData(n, true).length, useData(m, false).length];
}

// Wrapped callees are checked like plain ones.
export function Wrapped(p: { n: number }, touch: (o: { n: number }) => void, form: number) {
  const q = startQuery();
  touch(p);
  if (form === 0) return (q.todos)({ limit: p.n }).length;
  if (form === 1) return (q.todos as Query['todos'])({ limit: p.n }).length;
  if (form === 2) return (q.todos satisfies Query['todos'])({ limit: p.n }).length;
  if (form === 3) return q.todos!({ limit: p.n }).length;
  return (<Query['todos']>q.todos)({ limit: p.n }).length;
}

// A receiver that is not a name is evaluated once, and keeps its optional chain.
export function Receivers(p: { id: string | null; first: number }, touch: (o: { first: number }) => void) {
  const q = startQuery();
  touch(p);
  const chained = (p.id ? q.todo({ id: p.id }) : null)?.comments({ first: p.first });
  return [startQuery().todos({ limit: p.first }).length, q.todo({ id: '1' })!.comments({ first: p.first }).length, chained?.length ?? null];
}

// A read nested in another's computed key, arguments or callback keeps its own check.
export function NestedKey(p: { n: number; m: number }, touch: (o: { n: number }) => void, seen: number[]) {
  const q = startQuery();
  touch(p);
  q[(seen.push(q.todos({ limit: p.n }).length), 'todos')]({ limit: p.m });
  return seen[0];
}

export function NestedCallback(p: { n: number }, touch: (o: { n: number }) => void) {
  const q = startQuery();
  touch(p);
  return q.todos({ limit: 1 }).map((todo) => `${todo.comments({ first: p.n }).length}`);
}

// An input object changed in place after the query started.
export function InPlace(filter: { done: boolean }, change: (filter: { done: boolean }) => void) {
  const q = startQuery();
  change(filter);
  return q.todos({ filter }).length;
}

// Values as they are sent: `-0` is 0, NaN is NaN, and a default of the variable
// definition is the value of a variable left out.
function negativeDefault(todo: Todo, first = -0) {
  return todo.comments({ first }).length;
}

export function NegativeZero() {
  return negativeDefault(startQuery().todo({ id: '1' })!);
}

export function NotANumber(n: number) {
  return startQuery().todos({ limit: n }).length;
}

function defaulted(todo: Todo, first: number | null = 2) {
  return todo.comments({ first }).length;
}

export function VariableDefault(p: { n?: number | null }) {
  return defaulted(startQuery().todo({ id: '1' })!, p.n);
}

// A parameter named like the check.
export function Shadowed(n: number, $tactiqlVerify: () => string, $tactiqlReceiver: number) {
  return startQuery().todo({ id: '1' })!.comments({ first: n }).length + $tactiqlReceiver + $tactiqlVerify().length;
}
