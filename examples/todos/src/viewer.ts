import { createContext } from 'react';
import type { User } from './graphql';

/**
 * The signed-in user, provided where the todos are shown and read by the components that
 * need it, without a prop on the way down. What each reader reads is added to the query of
 * every provider (TodoList's): the default is null, so a reader outside reads nothing.
 */
export const ViewerContext = createContext<User | null>(null);
