import { startQuery, type Todo } from '../graphql';

// Factories picked by a condition (QA pass 8, #7): the function the call returns is any of theirs.
const qaPickA = () => (todo: Todo) => todo.text;
const qaPickB = () => (todo: Todo) => String(todo.done);
const qaPickC = () => (todo: Todo) => todo.author?.name ?? 'nobody';
const qaTwiceA = () => () => (todo: Todo) => todo.text;
const qaTwiceB = () => () => (todo: Todo) => String(todo.done);

export function Picked(flag: boolean) {
  return (flag ? qaPickA : qaPickB)()(startQuery().todos({ limit: 1 })[0]!);
}
export function PickedOfThree(which: number) {
  return (which === 0 ? qaPickA : which === 1 ? qaPickB : qaPickC)()(startQuery().todos({ limit: 2 })[0]!);
}
export function PickedOrDefault(flag: boolean) {
  const picked = flag ? qaPickA : undefined;
  return (picked ?? qaPickB)()(startQuery().todos({ limit: 3 })[0]!);
}
export function PickedTwice(flag: boolean) {
  return (flag ? qaTwiceA : qaTwiceB)()()(startQuery().todos({ limit: 4 })[0]!);
}
