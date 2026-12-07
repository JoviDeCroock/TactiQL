import type { ReactNode } from 'react';
import { startQuery } from './graphql';
import { Viewer } from './context';

/** Provides the viewer: its query holds what the readers of the context read. */
export function ViewerProvider({ children }: { children?: ReactNode }) {
  const viewer = startQuery().viewer;
  return <Viewer.Provider value={viewer}>{children}</Viewer.Provider>;
}
