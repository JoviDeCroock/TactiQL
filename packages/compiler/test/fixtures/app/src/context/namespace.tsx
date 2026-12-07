import { startQuery } from '../graphql';
import * as Contexts from './viewer';

// A context reached through a namespace import is not found by its providers and readers.
export function NamespaceProvider() {
  const viewer = startQuery().viewer;
  return <Contexts.ViewerContext.Provider value={{ viewer, signOut() {} }}>{null}</Contexts.ViewerContext.Provider>;
}

export function NamespaceShorthand() {
  const viewer = startQuery().viewer;
  return <Contexts.ViewerContext value={{ viewer, signOut() {} }}>{null}</Contexts.ViewerContext>;
}

export const kept = Contexts.TodoContext;
