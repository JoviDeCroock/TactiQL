// What the state fixtures need from React.
declare function useState<S>(initial: S): [S, (value: S | ((previous: S) => S)) => void];
declare function useEffect(effect: () => void, deps?: readonly unknown[]): void;
declare function useRef<T>(initial: T): { current: T };
declare function useContext<T>(context: { readonly value: T }): T;
declare function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
declare function createContext<T>(value: T): { readonly value: T };
declare function useStore<T>(store: { get(): T }): { value: T };
declare function useCallback<T>(fn: T, deps: readonly unknown[]): T;
