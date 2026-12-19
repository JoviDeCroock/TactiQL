import { lazy } from 'react';
import { startQuery, type Todo } from '../graphql';

type Loaded = Promise<{ default: (props: { todo: Todo }) => React.JSX.Element | null }>;

// Loaders the compiler cannot read: a specifier in a variable, a template string, a loader handed in, a package's module.
const path = './lazyDetails';
const FromVariable = lazy(() => import(path) as Loaded);
export function Variable() {
  return <FromVariable todo={startQuery().todos({ limit: 1 })[0]!} />;
}
const name = 'Details';
const FromTemplate = lazy(() => import(`./lazy${name}`) as Loaded);
export function Template() {
  return <FromTemplate todo={startQuery().todos({ limit: 2 })[0]!} />;
}
export function FromProp({ load }: { load: () => Loaded }) {
  const Loaded = lazy(load);
  return <Loaded todo={startQuery().todos({ limit: 3 })[0]!} />;
}
const FromPackage = lazy(() => import('lazy-package') as unknown as Loaded);
export function Package() {
  return <FromPackage todo={startQuery().todos({ limit: 4 })[0]!} />;
}
