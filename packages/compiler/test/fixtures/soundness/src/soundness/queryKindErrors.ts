import { connect, defineQuery, startPages, startQuery } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// Messages that can fire in several kinds of query name the one they are in: api.query(), startPages(), startQuery(), a definition.

const api = connect({} as Client);
let calls = 0;
const next = () => ++calls;
const make = (n: number) => ({ limit: n });
const first = (n: number) => ({ first: n });
declare function check(): boolean;
declare const p: { opts?: { list: number[] } };
export async function call() {
  return api.query((query) => query.todos({ limit: next() }).map((todo) => todo.text));
}
export async function guard() {
  return api.query((query) => (check() ? query.todos({ limit: 1 }).map((todo) => todo.text) : []));
}
export async function throws() {
  return api.query((query) => {
    if (!p.opts) return [];
    return query.todos({ limit: p.opts.list[0]!.valueOf() }).map((todo) => todo.text);
  });
}
export async function argsCall(n: number) {
  return api.query((query) => query.todos(make(n)).map((todo) => todo.text));
}
export function Feed(n: number) {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ ...first(n), after }), (page) => page.pageInfo.endCursor);
  return feed.pages;
}
export function Guard() {
  const query = startQuery();
  return check() ? query.todos({ limit: 1 }).map((todo) => todo.text) : [];
}
export const defined = defineQuery((query, n: number) => query.todos(make(n)));
export const definedGuard = defineQuery((query, n: number) => (check() ? query.todos({ limit: n, offset: 1 }) : []));
