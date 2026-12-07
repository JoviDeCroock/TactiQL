// React's hooks, as a library declares them.
export declare function useState<S>(initial: S | (() => S)): [S, (value: S) => void];
export declare function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
export declare function useDeferredValue<T>(value: T): T;
export declare function useReducer<S, A, I>(reducer: (state: S, action: A) => S, initial: I, init: (initial: I) => S): [S, (action: A) => void];
export declare function useSyncExternalStore<T>(subscribe: (onChange: () => void) => () => void, snapshot: () => T): T;
export declare function useEffect(effect: () => void, deps?: readonly unknown[]): void;
export declare function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]): T;
// A library hook that runs what it is given.
export declare function useThing<T>(compute: () => T): T;
