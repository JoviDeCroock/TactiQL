// React's hooks, as a library declares them.
export declare function useState<S>(initial: S): [S, (value: S) => void];
export declare function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
export declare function useDeferredValue<T>(value: T): T;
