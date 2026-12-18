import { connect, defineQuery, startPages, startQuery } from '../graphql'; import type { Client } from '@tactiql/runtime/react';

// What each message of queryKindErrors.ts says to write.
const api = connect({} as Client);
let calls = 0;
const next = () => ++calls;
const make = (n: number) => ({ limit: n });
const first = (n: number) => ({ first: n });
const check = () => true;
export async function call() {
  const limit = next();
  return api.query((query) => query.todos({ limit }).map((todo) => todo.text));
}
export async function guard() {
  const ok = check();
  return api.query((query) => (ok ? query.todos({ limit: 1 }).map((todo) => todo.text) : []));
}
export async function argsCall(_client: Client | undefined, n: number) {
  const args = make(n);
  return api.query((query) => query.todos(args).map((todo) => todo.text));
}
export function Feed(n: number) {
  const args = first(n);
  const feed = startPages((query, after: string | null = null) => query.todoPages({ ...args, after }), (page) => page.pageInfo.endCursor);
  return feed.pages;
}
export const defined = defineQuery((query, args: { limit: number }) => query.todos(args));
export function Defined(n: number) {
  return startQuery(defined, make(n)).map((todo) => todo.text);
}
export const definedGuard = defineQuery((query, { ok }: { ok: boolean }) => (ok ? query.todos({ limit: 1 }) : []));
export function DefinedGuard() {
  return startQuery(definedGuard, { ok: check() }).map((todo) => todo.text);
}
