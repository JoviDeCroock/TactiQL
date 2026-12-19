import { startQuery, type Todo, type User } from '../graphql';
import * as settings from './moduleValues';
import defaults, { AVATAR, Config } from './moduleValues';

// A value every query can compute, passed on as a fragment argument by a function that receives data:
// a const read by name, through a namespace import, a static of a class, and a member of a default export.
function avatar(user: User, size: number) {
  return user.avatar({ size });
}
export function Named() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => avatar(todo.author!, AVATAR.size));
}
export function Namespace() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => avatar(todo.author!, settings.AVATAR.size));
}
export function Fixed() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => avatar(todo.author!, Config.fixed));
}
export function Static() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => avatar(todo.author!, Config.size));
}
export function DefaultExport() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => avatar(todo.author!, defaults.size));
}

// Read where the data is: each query including the fragment computes them where it starts.
function sizes(user: User) {
  return [user.avatar({ size: settings.AVATAR.size }), user.avatar({ size: Config.size }), user.avatar({ size: defaults.size })];
}
export function Read() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => sizes(todo.author!));
}
