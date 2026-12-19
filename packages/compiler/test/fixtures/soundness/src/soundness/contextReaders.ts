import type { User } from '../graphql'; import { createContext, use, useContext } from 'react';

// Readers of a context that carries schema data: what they read is added to every provider's query.
export const Session = createContext<{ viewer: User | null; signOut: () => void } | null>(null);

export function Name() {
  return useContext(Session)?.viewer?.name;
}

export function Avatar() {
  const session = useContext(Session);
  return session?.viewer?.avatar({ size: 40 });
}

export function Written() {
  return use(Session)?.viewer?.todos.map((todo) => todo.text);
}
