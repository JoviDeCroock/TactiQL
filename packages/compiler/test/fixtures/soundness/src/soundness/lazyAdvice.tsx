import { lazy } from 'react';
import { startQuery } from '../graphql';

// lazyUnread.tsx's advice: the loader written in place, with the path written out; or an id given to a component that queries.
const InPlace = lazy(() => import('./lazyDetails'));
export function WrittenInPlace() {
  return <InPlace todo={startQuery().todos({ limit: 1 })[0]!} />;
}
const ById = lazy(() => import('./lazyById'));
export function GivenAnId() {
  return <ById id={startQuery().todos({ limit: 2 })[0]!.id} />;
}
