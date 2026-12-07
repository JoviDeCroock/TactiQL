import { startQuery } from '../graphql';

type Paging = { limit: number; offset?: number };
type Filter = { done?: boolean };

// A spread of an object.
export function Spread(base: Paging) {
  const q = startQuery();
  return q.todos({ ...base, offset: 1 }).map((todo) => todo.id);
}

export function SpreadGuarded(paging?: Paging) {
  const q = startQuery();
  return paging ? q.todos({ ...paging }).map((todo) => todo.id) : 'none';
}

// One of two objects.
export function Either(big: boolean) {
  const q = startQuery();
  return q.todos(big ? { limit: 3 } : { limit: 1 }).map((todo) => todo.id);
}

const SMALL = { limit: 1 };
const LARGE = { limit: 3, offset: 1 };
export function EitherConst(big: boolean) {
  const q = startQuery();
  return q.todos(big ? LARGE : SMALL).map((todo) => todo.id);
}

// A parameter default.
export function Defaulted(paging: Paging = { limit: 2 }) {
  const q = startQuery();
  return q.todos(paging).map((todo) => todo.id);
}

export function DefaultedMember({ paging = { limit: 2 } }: { paging?: Paging }) {
  const q = startQuery();
  return q.todos(paging).map((todo) => todo.id);
}

// A destructured rename.
export function Renamed({ paging: args }: { paging: Paging }) {
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

// A nested object.
export function Nested(done: boolean) {
  const q = startQuery();
  return q.todos({ filter: { done } }).map((todo) => todo.id);
}

export function NestedConst(done: boolean) {
  const filter = { done };
  const q = startQuery();
  return q.todos({ filter }).map((todo) => todo.id);
}

export function NestedObject(filter: Filter) {
  const args = { filter, limit: 2 };
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

// satisfies, as const.
export function AsConst() {
  const args = { limit: 2 } as const;
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

export function Satisfies(limit: number) {
  const q = startQuery();
  return q.todos({ limit } satisfies Paging).map((todo) => todo.id);
}

export function SatisfiesConst(limit: number) {
  const args = { limit } satisfies Paging;
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

// Built up by assignment before the query starts.
export function Assigned(more: boolean) {
  const args: Paging = { limit: 1 };
  if (more) args.limit = 3;
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

export function AssignedLet(more: boolean) {
  let args: Paging;
  if (more) args = { limit: 3 };
  else args = { limit: 1 };
  const q = startQuery();
  return q.todos(args).map((todo) => todo.id);
}

// One of two objects under a guard.
export function EitherGuarded(big: boolean, paging?: Paging) {
  const q = startQuery();
  return paging ? q.todos(big ? paging : SMALL).map((todo) => todo.id) : 'none';
}
