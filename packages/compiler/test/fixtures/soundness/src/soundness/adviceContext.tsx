import { startQuery } from '../graphql'; import { useMemo } from 'react';
import { Session } from './contextReaders';

// TACTIQL1139 provide-query-data, with useMemo: "Provide query data, or an object literal or useMemo
// holding it". Its readers are contextReaders.ts, whose context has a default without data
// (give-context-default) and is imported by its name (import-by-name).
export function MemoProvider() {
  const viewer = startQuery().viewer;
  const value = useMemo(() => ({ viewer, signOut: () => {} }), [viewer]);
  return <Session value={value}>{null}</Session>;
}
