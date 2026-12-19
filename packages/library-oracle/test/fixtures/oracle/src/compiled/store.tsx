import { create } from 'zustand';
import { startQuery, type Todo } from '../graphql';

// A store set with the query's data in one module and read in another (storeReader.tsx): one project to the compiler.
export const useSharedStore = create<{ todo: Todo | null }>()(() => ({ todo: null }));
export function Setter() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  useSharedStore.setState({ todo });
  return null;
}
