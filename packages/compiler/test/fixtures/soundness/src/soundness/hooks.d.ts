// React's hooks, as a library declares them.
export declare function useState<S>(initial: S | (() => S)): [S, (value: S) => void];
export declare function useRef<T>(initial: T): { current: T };
export declare function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
export declare function useDeferredValue<T>(value: T): T;
export declare function useReducer<S, A, I>(reducer: (state: S, action: A) => S, initial: I, init: (initial: I) => S): [S, (action: A) => void];
export declare function useSyncExternalStore<T>(subscribe: (onChange: () => void) => () => void, snapshot: () => T): T;
export declare function useEffect(effect: () => void, deps?: readonly unknown[]): void;
export declare function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]): T;
// React's wrappers of components: what they make renders the component they are given.
export interface Exotic<P> {
  (props: P): JSX.Element;
  readonly $$typeof: symbol;
}
export declare function forwardRef<P, R>(render: (props: P, ref: R) => JSX.Element): Exotic<P>;
export declare function lazy<P>(load: () => Promise<{ default: (props: P) => JSX.Element }>): Exotic<P>;
// A library hook that runs what it is given.
export declare function useThing<T>(compute: () => T): T;
// A library's functions: what it is given, it may call.
export declare function iter(f: () => void): Iterable<number>;
export declare function sub<T>(base: new () => T, f: () => void): T;
export declare function each(handlers: { onItem: () => void }): void;
export declare function all(fns: readonly (() => void)[]): void;
export declare function adopt(runner: { go(): void }): void;
export declare class Thing {
  constructor(options: { render: () => void });
}
// A library's helper that runs the callback it is given with the object (callbackNeighboursCaught.ts).
export declare function libApply<T>(box: T, done: (box: T) => void): void;
