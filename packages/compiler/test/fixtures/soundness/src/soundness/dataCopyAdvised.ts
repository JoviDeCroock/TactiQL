import { startQuery, type Todo, type User } from '../graphql';

// dataCopyErrors.ts as its message advises: the data passed itself, and what was written over it as a parameter of its own.
function authorName(t: Todo, author: User | null = t.author) {
  return author?.name;
}
export function Other() {
  const [first, second] = startQuery().todos({ limit: 2 });
  return authorName(first!, second!.author);
}
