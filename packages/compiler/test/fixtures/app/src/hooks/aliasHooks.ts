import { startQuery } from '../graphql';

// Hooks the callers in aliases.tsx call through bindings, properties and conditionals.
export const useProfile = () => startQuery().viewer;

export function useList(limit: number) {
  return startQuery().todos({ limit });
}

export function useMe() {
  return startQuery().viewer;
}
