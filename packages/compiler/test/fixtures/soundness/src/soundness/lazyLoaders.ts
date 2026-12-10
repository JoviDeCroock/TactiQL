// A loader another module keeps in a const (lazyParents.tsx hands it to lazy()).
export const loadLazyDone = () => import('./lazyNamed').then((module) => ({ default: module.LazyDone }));
