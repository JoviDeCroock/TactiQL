import { startQuery } from '../graphql';

type Paging = { limit: number; offset?: number };
type Settings = { limit: number; theme: string };
const SMALL = { limit: 1 };
const make = (paging: Paging) => ({ limit: paging.limit + 1 });

// A spread that may or may not hold a member written before it.
export function SpreadOver(base: Paging) {
  const q = startQuery();
  return q.todos({ offset: 1, ...base }).map((todo) => todo.id);
}

// A spread of what a call returns.
export function SpreadCall(paging: Paging) {
  const q = startQuery();
  return q.todos({ ...make(paging), offset: 1 }).map((todo) => todo.id);
}

// A spread of an object with more than the arguments.
export function SpreadWide(settings: Settings) {
  const q = startQuery();
  return q.todos({ ...settings, offset: 1 }).map((todo) => todo.id);
}

// One side of two is what a call returns.
export function EitherCall(big: boolean, paging: Paging) {
  const q = startQuery();
  return q.todos(big ? make(paging) : SMALL).map((todo) => todo.id);
}

// A let assigned after the query starts.
export function AssignedAfter(more: boolean) {
  let args: Paging = { limit: 1 };
  const q = startQuery();
  if (more) args = { limit: 3 };
  return q.todos(args).map((todo) => todo.id);
}
