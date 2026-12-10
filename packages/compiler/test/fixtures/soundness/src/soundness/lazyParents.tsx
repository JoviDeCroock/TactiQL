import dynamic from 'next/dynamic';
import { lazy as preactLazy } from 'preact/compat';
import { lazy, memo, Suspense } from 'react';
import { startQuery } from '../graphql';
import { loadLazyDone } from './lazyLoaders';

// Each renders a component a loader loads, given schema data: what it reads is in this query, as for a static import.
const Default = lazy(() => import('./lazyDetails'));
export function FromDefault() {
  return <Default todo={startQuery().todos({ limit: 1 })[0]!} />;
}
const ThenDefault = lazy(() => import('./lazyNamed').then((module) => ({ default: module.LazyDone })));
export function FromThenDefault() {
  return <ThenDefault todo={startQuery().todos({ limit: 2 })[0]!} />;
}
const AwaitDefault = lazy(async () => ({ default: (await import('./lazyNamed')).LazyDone }));
export function FromAwaitDefault() {
  return <AwaitDefault todo={startQuery().todos({ limit: 3 })[0]!} />;
}
const Block = lazy(() => {
  return import('./lazyDetails');
});
export function FromBlock() {
  return <Block todo={startQuery().todos({ limit: 4 })[0]!} />;
}
const DynamicThen = dynamic(() => import('./lazyNamed').then((module) => module.LazyDone));
export function FromDynamicThen() {
  return <DynamicThen todo={startQuery().todos({ limit: 5 })[0]!} />;
}
const DynamicAwait = dynamic(async () => (await import('./lazyNamed')).LazyDone);
export function FromDynamicAwait() {
  return <DynamicAwait todo={startQuery().todos({ limit: 6 })[0]!} />;
}
const DynamicPattern = dynamic(() => import('./lazyNamed').then(({ LazyDone }) => LazyDone));
export function FromDynamicPattern() {
  return <DynamicPattern todo={startQuery().todos({ limit: 7 })[0]!} />;
}
// `ssr: false` and `loading` change nothing for the document.
const DynamicOptions = dynamic(() => import('./lazyDetails'), { ssr: false, loading: () => null });
export function FromDynamicOptions() {
  return <DynamicOptions todo={startQuery().todos({ limit: 8 })[0]!} />;
}
const DynamicLoader = dynamic({ loader: () => import('./lazyDetails') });
export function FromDynamicLoader() {
  return <DynamicLoader todo={startQuery().todos({ limit: 9 })[0]!} />;
}
const PreactLazy = preactLazy(() => import('./lazyDetails'));
export function FromPreact() {
  return <PreactLazy todo={startQuery().todos({ limit: 10 })[0]!} />;
}
// memo() of a lazy component, a lazy one of memo() and of forwardRef().
const MemoOfLazy = memo(lazy(() => import('./lazyDetails')));
export function FromMemoOfLazy() {
  return <MemoOfLazy todo={startQuery().todos({ limit: 11 })[0]!} />;
}
const LazyOfMemo = lazy(() => import('./lazyNamed').then((module) => ({ default: module.LazyAuthor })));
export function FromLazyOfMemo() {
  return <LazyOfMemo todo={startQuery().todos({ limit: 12 })[0]!} />;
}
const LazyOfRef = lazy(() => import('./lazyNamed').then((module) => ({ default: module.LazyRef })));
export function FromLazyOfRef() {
  return <LazyOfRef todo={startQuery().todos({ limit: 13 })[0]!} />;
}
// A loader in a const of this module, and one of another module.
const loadDetails = () => import('./lazyDetails');
const ConstLoader = lazy(loadDetails);
export function FromConstLoader() {
  return <ConstLoader todo={startQuery().todos({ limit: 14 })[0]!} />;
}
const ImportedLoader = lazy(loadLazyDone);
export function FromImportedLoader() {
  return <ImportedLoader todo={startQuery().todos({ limit: 15 })[0]!} />;
}
// A prop that is a field's argument there.
const Avatar = lazy(() => import('./lazyNamed').then((module) => ({ default: module.LazyAvatar })));
export function FromArgument(size: number) {
  return <Avatar todo={startQuery().todos({ limit: 16 })[0]!} size={size} />;
}
// Rendered for each item of a list, and under Suspense.
export function FromList() {
  return startQuery().todos({ limit: 17 }).slice(0, 2).map((todo) => <Default key={todo.id} todo={todo} />);
}
export function FromSuspense() {
  return (
    <Suspense fallback={null}>
      <ThenDefault todo={startQuery().todos({ limit: 18 })[0]!} />
    </Suspense>
  );
}
