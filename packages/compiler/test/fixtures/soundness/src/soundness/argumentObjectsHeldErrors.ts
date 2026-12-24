import { startQuery, type Todo, type User } from '../graphql';

// Arguments objects a function given data cannot have its callers compute: TACTIQL1004 or TACTIQL1005, saying why.
let MOVING = { size: 20 };
export function moveArguments() {
  MOVING = { size: 40 };
}
function movingAvatar(user: User) {
  return user.avatar(MOVING);
}
const CHANGED = { size: 20 };
function changedAvatar(user: User) {
  CHANGED.size = 40;
  return user.avatar(CHANGED);
}
const LARGE = { size: 96 };
function mixedAvatar(user: User, big: boolean) {
  return user.avatar(big ? LARGE : { size: 32 });
}
function spreadSideAvatar(user: User, big: boolean) {
  return user.avatar(big ? { ...LARGE } : { size: 32 });
}
const SIZES = [24, 48] as const;
function loopAvatars(user: User) {
  return SIZES.map((size) => user.avatar({ size }));
}
function loopOverProp(user: User, sizes: readonly number[]) {
  const out: (string | null)[] = [];
  for (const size of sizes) out.push(user.avatar({ size: size * 2 }));
  return out;
}
export function HeldErrors(big: boolean) {
  return startQuery().todos({ limit: 1 }).map((todo: Todo) => [
    movingAvatar(todo.author!), changedAvatar(todo.author!), mixedAvatar(todo.author!, big), spreadSideAvatar(todo.author!, big),
    loopAvatars(todo.author!), loopOverProp(todo.author!, [1, 2]),
  ]);
}
export function QueryLoop() {
  const viewer = startQuery().viewer;
  return SIZES.map((size) => viewer?.avatar({ size }));
}
