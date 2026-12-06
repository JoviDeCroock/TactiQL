import { startQuery } from '../graphql';

// Branches that read `text` on every side need no @include for it; those that read it
// on every side under `outer` need only `outer`. The name says which.

export function AlwaysNestedConditional(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer ? (flag ? todo.text : todo.text) : todo.text;
}

export function AlwaysChained(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer ? todo.text : flag ? todo.text : todo.text;
}

export function AlwaysNestedIf(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  if (outer) {
    if (flag) return todo.text;
    return todo.text;
  }
  return todo.text;
}

export function AlwaysEarlyExits(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  if (outer) return todo.text;
  if (flag) return todo.text;
  return todo.text;
}

export function AlwaysThreeDeep(outer: boolean, flag: boolean, other: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer ? (flag ? (other ? todo.text : todo.text) : todo.text) : todo.text;
}

export function OuterAnd(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer && (flag ? todo.text : todo.text);
}

export function OuterEarlyExit(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  if (!outer) return false;
  if (flag) return todo.text;
  return todo.text;
}

export function OuterNestedIf(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  if (outer) {
    if (flag) return todo.text;
    else return todo.text;
  }
  return undefined;
}

export function OuterThreeDeep(outer: boolean, flag: boolean, other: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer && (flag ? (other ? todo.text : todo.text) : todo.text);
}

export function OuterAndMore(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  const first = outer && todo.text;
  const second = outer && flag && todo.text;
  return [first, second];
}

export function NotOuterOr(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer || (flag ? todo.text : todo.text);
}

// The neighbours that still depend on a guard.
export function FlagOnlyOnOneSide(outer: boolean, flag: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer ? (flag ? todo.text : todo.done) : todo.done;
}

export function DifferentGuards(outer: boolean, flag: boolean, other: boolean) {
  const todo = startQuery().todo({ id: '1' })!;
  return outer ? (flag ? todo.text : todo.done) : other ? todo.text : todo.done;
}
