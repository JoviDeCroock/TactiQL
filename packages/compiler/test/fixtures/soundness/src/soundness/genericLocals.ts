import { startQuery } from '../graphql';

// A helper constrained to a shape reads an object field by its name, through a local, then a field of that object: the
// read is the one an inline `x.author?.name` makes, selected the same way.
type Authored = { author?: { name: string; todos: readonly { text: string }[] } | null; tags: readonly string[] };

function viaLocal<T extends Authored>(xs: readonly T[]) {
  return xs.map((x) => {
    const author = x.author;
    return author?.name;
  });
}
export function ViaLocal() {
  return viaLocal(startQuery().todos({ limit: 2 }));
}

function destructured<T extends Authored>(xs: readonly T[]) {
  return xs.map((x) => {
    const { author } = x;
    return author?.name;
  });
}
export function Destructured() {
  return destructured(startQuery().todos({ limit: 2 }));
}

function twoLevels<T extends Authored>(xs: readonly T[]) {
  return xs.map((x) => {
    const author = x.author;
    const first = author?.todos[0];
    return first?.text;
  });
}
export function TwoLevels() {
  return twoLevels(startQuery().todos({ limit: 2 }));
}

function nameOf<U extends { name: string }>(user: U | null | undefined) {
  return user?.name;
}
function handedOn<T extends Authored>(xs: readonly T[]) {
  return xs.map((x) => {
    const author = x.author;
    return nameOf(author);
  });
}
export function HandedOn() {
  return handedOn(startQuery().todos({ limit: 2 }));
}

function listLocal<T extends Authored>(xs: readonly T[]) {
  return xs.map((x) => {
    const tags = x.tags;
    const todos = x.author?.todos ?? [];
    return [...tags.map((tag) => tag.toUpperCase()), ...todos.map((todo) => todo.text)];
  });
}
export function ListLocal() {
  return listLocal(startQuery().todos({ limit: 2 }));
}

// The same four in a helper with no constraint: the caller's callback, typed by T, names the fields.
function mapWith<T, U>(xs: readonly T[], read: (x: T) => U) {
  return xs.map((x) => read(x));
}
export function CallbackLocal() {
  return mapWith(startQuery().todos({ limit: 2 }), (x) => {
    const author = x.author;
    return author?.name;
  });
}
export function CallbackDestructured() {
  return mapWith(startQuery().todos({ limit: 2 }), (x) => {
    const { author } = x;
    return author?.name;
  });
}
export function CallbackTwoLevels() {
  return mapWith(startQuery().todos({ limit: 2 }), (x) => {
    const author = x.author;
    const first = author?.todos[0];
    return first?.text;
  });
}
export function CallbackHandedOn() {
  return mapWith(startQuery().todos({ limit: 2 }), (x) => {
    const author = x.author;
    return nameOf(author);
  });
}
export function CallbackListLocal() {
  return mapWith(startQuery().todos({ limit: 2 }), (x) => {
    const tags = x.tags;
    const todos = x.author?.todos ?? [];
    return [...tags.map((tag) => tag.toUpperCase()), ...todos.map((todo) => todo.text)];
  });
}
