import { startMutation, startQuery, type Todo } from '../graphql';

// The development check of hoisted arguments (`verify`): each of these compiles, and
// the value the source computes at the read is not the one the query was started with.

// Code out of sight is assumed not to change what it is given.
export function OutOfSight(p: { n: number }, touch: (o: { n: number }) => void) {
  const q = startQuery();
  touch(p);
  return q.todos({ limit: p.n }).length;
}

// Property reads are assumed to be plain.
export function Getter(p: { readonly n: number }) {
  const q = startQuery();
  return q.todos({ limit: p.n }).length;
}

// The same through a nested input object, and through a guard.
export function Nested(p: { done: boolean }, touch: (o: { done: boolean }) => void) {
  const q = startQuery();
  touch(p);
  return q.todos({ filter: { done: p.done } }).length;
}

export function Guarded(p: { show: boolean }, touch: (o: { show: boolean }) => void) {
  const q = startQuery();
  touch(p);
  return p.show ? q.todo({ id: '1' })!.comments({ first: 1 }).length : null;
}

/** A guard read through a getter: what it returns is no write the compiler can see. */
export function GuardedGetter(p: { show: boolean }) {
  const q = startQuery();
  return p.show ? q.todo({ id: '1' })!.comments({ first: 1 }).length : null;
}

// Read from a mutation's result: its arguments are sent with the mutation.
export async function AfterMutation(p: { n: number }, touch: (o: { n: number }) => void) {
  const mutation = startMutation();
  const todo = await mutation.addTodo({ text: 'x' });
  touch(p);
  return todo.comments({ first: p.n }).length;
}

// Valid programs: nothing changes between the start and the read.
export function Props(p: { n: number; status: 'OPEN' | 'DONE' | null; ids: string[] }) {
  const q = startQuery();
  const a = q.todos({ limit: p.n, status: p.status }).length;
  const b = q.todos({ filter: { authorIds: p.ids, done: null } }).length;
  return [a, b];
}

export function Optional(p: { n?: number }) {
  const q = startQuery();
  return q.todos({ limit: p.n, offset: undefined }).length;
}

export function InputObject(p: { filter: { done?: boolean; authorIds?: string[] } }) {
  const q = startQuery();
  return q.todos({ filter: p.filter }).length;
}

export function Loop(p: { first: number }) {
  const q = startQuery();
  return q.todos({ limit: 2 }).map((todo) => todo.comments({ first: p.first }).length);
}

export function OptionalChain(p: { id: string | null; first: number }) {
  const q = startQuery();
  const todo = p.id ? q.todo({ id: p.id }) : undefined;
  return todo?.comments({ first: p.first }).map((comment) => comment.body) ?? null;
}

export function Bracket(p: { n: number }) {
  const q = startQuery();
  return q['todos']({ limit: p.n }).length;
}

export function WrittenBefore(p: { n: number }) {
  p.n++;
  const q = startQuery();
  return q.todos({ limit: p.n }).length;
}

// Inside a fragment: the argument is bound where the fragment is spread.
function countComments(todo: Todo, first: number) {
  return todo.comments({ first }).length;
}

export function FragmentArgument(p: { n: number }, touch: (o: { n: number }) => void) {
  const todo = startQuery().todo({ id: '1' })!;
  touch(p);
  return countComments(todo, p.n);
}

// One fragment spread twice with different values: each read is checked against the
// value of the spread its data is under.
export function FragmentTwice(p: { a: number; b: number }, touch: (o: { a: number; b: number }) => void) {
  const q = startQuery();
  touch(p);
  return [countComments(q.todo({ id: '1' })!, p.a), countComments(q.todo({ id: '2' })!, p.b)];
}

// Spread on a todo and on a todo inside it, reading below both: the response path of the
// inner spread is a prefix of where the outer spread's read is made.
function nestedComments(todo: Todo, first: number) {
  return todo.author!.todos[0]!.comments({ first }).length;
}

export function FragmentNested(p: { a: number; b: number }, touch: (o: { a: number; b: number }) => void) {
  const todo = startQuery().todo({ id: '1' })!;
  touch(p);
  return [nestedComments(todo, p.a), nestedComments(todo.author!.todos[0]!, p.b)];
}

export function FragmentLiteral() {
  const todo = startQuery().todo({ id: '1' })!;
  return countComments(todo, 2);
}
