import type { Todo, User } from '../graphql';

// The session: schema data as a member of an object, with a function beside it.
export const ViewerContext = createContext<{ viewer: User | null; signOut: () => void } | null>(null);
// The product of compound components: schema data as the value itself.
export const TodoContext = createContext<Todo | null>(null);
