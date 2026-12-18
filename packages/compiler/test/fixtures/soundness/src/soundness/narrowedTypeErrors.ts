import { startQuery, type Todo, type User } from '../graphql';

// A type predicate, an assertion or a cast that gives schema data a type it cannot be.
function isUser(x: unknown): x is User {
  return (x as { __typename?: string }).__typename === 'User';
}
function assertUser(x: unknown): asserts x is User {
  if (!isUser(x)) throw new Error('not a user');
}
function hasName(x: unknown): x is { name: string } {
  return typeof x === 'object' && x !== null && 'name' in x;
}

export function Predicate() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  // @ts-expect-error: a Todo narrowed to a User is never, on purpose
  return isUser(todo) ? todo.name : todo.text;
}

export function Assertion() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  assertUser(todo);
  // @ts-expect-error: a Todo asserted to be a User is never, on purpose
  return todo.name;
}

export function ThroughUnknown() {
  const todo: unknown = startQuery().todos({ limit: 1 })[0]!;
  if (isUser(todo)) return todo.name;
  return null;
}

export function Cast() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (todo as unknown as User).name;
}

export function Structural() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return hasName(todo) ? todo.name : todo.text;
}

export function Intersection(props: { todo: Todo & { name: string } }) {
  return props.todo.name;
}

// An overload that says it returns what its implementation does not.
function lie(a: Todo): User;
function lie(a: Todo): Todo | User {
  return a;
}
export function Overload() {
  return lie(startQuery().todos({ limit: 1 })[0]!).name;
}
