import type { Todo, User } from '../../graphql';

// A helper of another module that makes a provider's value.
export const pair = (viewer: User | null, todos: readonly Todo[]) => ({ viewer, todos });
