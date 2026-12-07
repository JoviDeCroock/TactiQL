import { createContext, useContext } from 'react';
import { startQuery, type User } from '../../graphql';

// A context holding schema data is null outside its providers, not where a query starts:
// a reader's check of it is no condition of the provider's query.
const Viewer = createContext<User | null>(null);

function Name() {
  const viewer = useContext(Viewer);
  if (!viewer) return null;
  return <b>{viewer.name}</b>;
}

export function Checked() {
  const viewer = startQuery().viewer;
  return <Viewer value={viewer}><Name /></Viewer>;
}
