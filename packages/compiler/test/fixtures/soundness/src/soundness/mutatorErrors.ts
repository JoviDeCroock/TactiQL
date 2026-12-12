import { startQuery } from '../graphql';

// A built-in mutator changes the value the query was started with, however its callee is
// written: a dot, a literal or template key, a key the checker knows, a const alias, a
// destructured binding, an alias of its owner, through globalThis. Each read is TACTIQL1004.
const ASSIGN = 'assign';
const SET = 'set';
const PUSH = 'push';
const assign = Object.assign;
const set = Reflect.set;
const { assign: merge } = Object;
const { set: put } = Reflect;
const O = Object;
const Re = Reflect;

export function AssignDot(p: { n: number }) {
  const q = startQuery();
  Object.assign(p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignBracket(p: { n: number }) {
  const q = startQuery();
  Object['assign'](p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignTemplateKey(p: { n: number }) {
  const q = startQuery();
  Object[`assign`](p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignConstKey(p: { n: number }) {
  const q = startQuery();
  Object[ASSIGN](p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignConstAlias(p: { n: number }) {
  const q = startQuery();
  assign(p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignDestructured(p: { n: number }) {
  const q = startQuery();
  merge(p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignAliasedOwner(p: { n: number }) {
  const q = startQuery();
  O.assign(p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function AssignGlobalThis(p: { n: number }) {
  const q = startQuery();
  globalThis.Object['assign'](p, { n: 2 });
  return q.todos({ limit: p.n }).length;
}

export function SetDot(p: { n: number }) {
  const q = startQuery();
  Reflect.set(p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetBracket(p: { n: number }) {
  const q = startQuery();
  Reflect['set'](p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetTemplateKey(p: { n: number }) {
  const q = startQuery();
  Reflect[`set`](p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetConstKey(p: { n: number }) {
  const q = startQuery();
  Reflect[SET](p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetConstAlias(p: { n: number }) {
  const q = startQuery();
  set(p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetDestructured(p: { n: number }) {
  const q = startQuery();
  put(p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetAliasedOwner(p: { n: number }) {
  const q = startQuery();
  Re.set(p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function SetGlobalThis(p: { n: number }) {
  const q = startQuery();
  globalThis.Reflect.set(p, 'n', 2);
  return q.todos({ limit: p.n }).length;
}

export function PushDot(p: number[]) {
  const q = startQuery();
  p.push(2);
  return q.todos({ limit: p.length }).length;
}

export function PushBracket(p: number[]) {
  const q = startQuery();
  p['push'](2);
  return q.todos({ limit: p.length }).length;
}

export function PushTemplateKey(p: number[]) {
  const q = startQuery();
  p[`push`](2);
  return q.todos({ limit: p.length }).length;
}

export function PushConstKey(p: number[]) {
  const q = startQuery();
  p[PUSH](2);
  return q.todos({ limit: p.length }).length;
}

// An array whose type is a union of array types.
export function PopUnion(p: string[] | number[]) {
  const q = startQuery();
  p.pop();
  return q.todos({ limit: p.length }).length;
}

export function PopUnionBracket(p: string[] | number[] | undefined) {
  const q = startQuery();
  p?.['pop']();
  return q.todos({ limit: p?.length }).length;
}
