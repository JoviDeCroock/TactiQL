import { defineQuery, startQuery, type User } from '../graphql';

// Calls in an argument that are not computed where the query starts: TACTIQL1004.

// `Number(box)` runs the object's `valueOf`: code of the program.
export function ImpureValueOf(box: { valueOf(): number }) {
  return startQuery().todos({ limit: Number(box) }).length;
}

// Not pure: another value each time.
export function ImpureRandom() {
  return startQuery().todos({ limit: Math.floor(Math.random() * 3) }).length;
}

// A name of the program's, not the global.
export function ImpureShadowed(limit: string) {
  const parseFloat = (text: string) => text.length;
  return startQuery().todos({ limit: parseFloat(limit) }).length;
}

// A method of what may be an object with a method of that name.
export function ImpureMaybeObject(text: string | { trim(): string }) {
  return startQuery().search({ text: typeof text === 'string' ? text.trim() : '' }).length;
}

// `URLSearchParams` is an object the code can change (`params.set`) between the start and the read: its `get` is not a
// conversion of a primitive. Read it into a const before the query starts.
export function ImpureSearchParams(params: URLSearchParams) {
  return startQuery().search({ text: params.get('q') ?? '' }).length;
}

// A value read after the query starts, converted: the conversion does not make it known earlier.
export function ImpureLate(limit: string) {
  const q = startQuery();
  const late = limit + '0';
  return q.todos({ limit: Number(late) }).length;
}

// A conversion that may throw, after code that may throw first: computed early, it would throw in its place.
export function ImpureThrowsFirst(n: number, digits: number, json: string) {
  const q = startQuery();
  JSON.parse(json);
  return q.search({ text: n.toFixed(digits) }).length;
}

// In a function that receives data, a conversion that may throw is not computed by the caller (TACTIQL1005).
function impureAvatarOf(user: User, size: number, digits: number) {
  return user.avatar({ size: Number(size.toFixed(digits)) });
}

export function ImpureFragmentThrows(size: number) {
  return startQuery().todos({ limit: 1 }).map((todo) => todo.author && impureAvatarOf(todo.author, size, 2));
}

// A definition computes its variables from its argument and module constants: a conversion of anything else is refused,
// and the message names what it converts, not the conversion (TACTIQL1092).
let impureOutside = '3';
export const impureDefined = defineQuery((query, limit: string) => query.todos({ limit: Number.parseInt(impureOutside) + Number(limit) }).map((todo) => todo.text));

export function ImpureDefinition() {
  impureOutside = '4';
  return startQuery(impureDefined, '1');
}

// A `void` result may be any value at run time (a `() => void` type takes a function returning an object): converting it
// may run the object's `toString`.
export function ImpureVoid(done: () => void) {
  const result = done();
  return startQuery().search({ text: String(result) }).length;
}
