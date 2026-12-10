import { startQuery } from '../graphql';

// What the messages of argumentFormErrors.ts say to write.

type Paging = { limit: number; offset?: number };
type Settings = { limit: number; theme: string };
const SMALL = { limit: 1 };
const make = (paging: Paging) => ({ limit: paging.limit + 1 });

export function SpreadOver(base: Paging) {
  const q = startQuery();
  return q.todos({ ...base, offset: base.offset ?? 1 }).map((todo) => todo.id);
}

export function SpreadCall(paging: Paging) {
  const args = make(paging);
  const q = startQuery();
  return q.todos({ ...args, offset: 1 }).map((todo) => todo.id);
}

export function SpreadWide(settings: Settings) {
  const q = startQuery();
  return q.todos({ limit: settings.limit, offset: 1 }).map((todo) => todo.id);
}

export function EitherCall(big: boolean, paging: Paging) {
  const args = make(paging);
  const q = startQuery();
  return q.todos(big ? args : SMALL).map((todo) => todo.id);
}

export function AssignedAfter(more: boolean) {
  let args: Paging = { limit: 1 };
  if (more) args = { limit: 3 };
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

// A spread that may or may not hold a member written before it: it wins where it holds it.
export function SpreadUnder(base: Paging) {
  const q = startQuery();
  return q.todos({ offset: 1, ...base }).map((todo) => todo.id);
}
