import dynamic from 'next/dynamic';
import { lazy } from 'react';
import { startQuery } from '../graphql';

// `dynamic({ loader })`, the loader by its name.
const loader = () => import('./lazyDetails');
const Shorthand = dynamic({ loader });
export function FromShorthand() {
  return <Shorthand todo={startQuery().todos({ limit: 1 })[0]!} />;
}
// The other way round than in qa8LazyRefused.tsx: a spread before `default` or `loader` is replaced by it.
const SpreadFirst = lazy(() => import('./qa8LazyOverride').then((m) => ({ ...m.qaOverride, default: m.QaPlain })));
export function FromSpreadFirst() {
  return <SpreadFirst todo={startQuery().todos({ limit: 2 })[0]!} />;
}
const options = { ssr: true };
const OptionsFirst = dynamic({ ...options, loader: () => import('./lazyNamed').then((m) => m.LazyDone) });
export function FromOptionsFirst() {
  return <OptionsFirst todo={startQuery().todos({ limit: 3 })[0]!} />;
}
