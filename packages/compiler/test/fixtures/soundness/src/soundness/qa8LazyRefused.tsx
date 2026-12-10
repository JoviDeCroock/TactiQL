import dynamic from 'next/dynamic';
import { lazy } from 'react';
import { startQuery } from '../graphql';

// QA pass 8, #2: a spread after `default` may replace the component.
const Overridden = lazy(() => import('./qa8LazyOverride').then((m) => ({ default: m.QaPlain, ...m.qaOverride })));
export function FromOverridden() {
  return <Overridden todo={startQuery().todos({ limit: 1 })[0]!} />;
}
// #14: a spread after `loader` may replace the loader.
const config = Math.random() > 0.5 ? { loader: () => import('./lazyNamed').then((m) => m.LazyDone) } : {};
const Replaced = dynamic({ loader: () => import('./lazyDetails'), ...config });
export function FromReplaced() {
  return <Replaced todo={startQuery().todos({ limit: 2 })[0]!} />;
}
