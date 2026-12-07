import { startQuery, type Todo, type User } from '../graphql';

// A value every query can compute, passed on as a child's argument by a function that
// receives data, may be `undefined`: the child's destructuring default applies, as in
// JavaScript, at every level, and the query starts with what the child's read uses.
const SETTINGS: { avatar?: number; size?: number; show?: boolean } = {};

function avatar({ user, size = 32 }: { user: User; size?: number }) {
  return user.avatar({ size });
}
function nested({ user, options: { size = 32 } = {} }: { user: User; options?: { size?: number } }) {
  return user.avatar({ size });
}
function shown({ user, show = true }: { user: User; show?: boolean }) {
  return show ? user.name : null;
}
// Passed on twice: the function between has a default of its own, which applies first.
function middle({ user, size = 16 }: { user: User; size?: number }) {
  return avatar({ user, size });
}

// One function per form: each reads the avatar with one size.
type Settings = { avatar?: number; size?: number; show?: boolean };
function plain(todo: Todo) {
  return todo.author && avatar({ user: todo.author, size: SETTINGS.avatar });
}
function inner(todo: Todo) {
  return todo.author && nested({ user: todo.author, options: { size: SETTINGS.avatar } });
}
function whole(todo: Todo) {
  return todo.author && nested({ user: todo.author, options: SETTINGS });
}
function condition(todo: Todo) {
  return todo.author && shown({ user: todo.author, show: SETTINGS.show });
}
function twice(todo: Todo) {
  return todo.author && middle({ user: todo.author, size: SETTINGS.avatar });
}
export function Plain(settings: Settings) {
  Object.assign(SETTINGS, settings);
  return startQuery().todos({ limit: 1 }).map((todo) => plain(todo));
}
export function Inner(settings: Settings) {
  Object.assign(SETTINGS, settings);
  return startQuery().todos({ limit: 1 }).map((todo) => inner(todo));
}
export function Whole(settings: Settings) {
  Object.assign(SETTINGS, settings);
  return startQuery().todos({ limit: 1 }).map((todo) => whole(todo));
}
export function Condition(settings: Settings) {
  Object.assign(SETTINGS, settings);
  return startQuery().todos({ limit: 1 }).map((todo) => condition(todo));
}
export function Twice(settings: Settings) {
  Object.assign(SETTINGS, settings);
  return startQuery().todos({ limit: 1 }).map((todo) => twice(todo));
}
