import { startQuery, type Todo, type User } from '../graphql';
import { AVATAR } from './moduleValues';

// The arguments of a field in a function given data, written as an object that is not a literal: a module-level const
// of one (each query reads its members where it starts, or the literal its type says), or one of two literals chosen by
// a parameter (each member chosen as the object is).
const TINY = { size: 16 } as const;
const PLAIN = { size: 20 };
function constObjectAvatar(user: User) {
  return user.avatar(TINY);
}
function plainObjectAvatar(user: User) {
  return user.avatar(PLAIN);
}
function importedObjectAvatar(user: User) {
  return user.avatar(AVATAR);
}
function spreadObjectAvatar(user: User) {
  return user.avatar({ ...PLAIN });
}
function eitherObjectAvatar(user: User, big: boolean) {
  return user.avatar(big ? { size: 96 } : { size: 32 });
}
export function ConstObject() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => constObjectAvatar(todo.author!));
}
export function PlainObject() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => plainObjectAvatar(todo.author!));
}
export function ImportedObject() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => importedObjectAvatar(todo.author!));
}
export function SpreadObject() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => spreadObjectAvatar(todo.author!));
}
export function EitherObject(big: boolean) {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => eitherObjectAvatar(todo.author!, big));
}

// Two functions given the same object, each with a constant of its own under the same argument: two answers.
const ROOMY = { size: 64 };
function plainMemberAvatar(user: User) {
  return user.avatar({ size: PLAIN.size });
}
function roomyMemberAvatar(user: User) {
  return user.avatar({ size: ROOMY.size });
}
export function TwoConstants() {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => `${plainMemberAvatar(todo.author!)} ${roomyMemberAvatar(todo.author!)}`);
}
