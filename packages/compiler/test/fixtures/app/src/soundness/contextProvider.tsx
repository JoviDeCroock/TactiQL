import { startQuery } from '../graphql';
import { Session } from './contextReaders';

// Provides query data: the readers' fields are in this query.
export function Provider() {
  const viewer = startQuery().viewer;
  return <Session.Provider value={{ viewer, signOut: () => {} }}>{null}</Session.Provider>;
}
