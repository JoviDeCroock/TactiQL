import { startQuery, type Todo } from '../graphql';

// A copy that holds other schema data: the fragment spread on the copied data would not select it.
function authorName(t: Todo) {
  return t.author?.name;
}
export function Other() {
  const [first, second] = startQuery().todos({ limit: 2 });
  return authorName({ ...first!, author: second!.author });
}
export function Two() {
  const [first, second] = startQuery().todos({ limit: 2 });
  return authorName({ ...first!, ...second! });
}
