// What the state fixtures need from React.
declare function useState<S>(initial: S): [S, (value: S | ((previous: S) => S)) => void];
declare function useEffect(effect: () => void, deps?: readonly unknown[]): void;
declare function useRef<T>(initial: T): { current: T };
interface Context<T> {
  (props: { value: T; children?: unknown }): JSX.Element;
  readonly Provider: (props: { value: T; children?: unknown }) => JSX.Element;
  readonly Consumer: (props: { children: (value: T) => unknown }) => JSX.Element;
  displayName?: string;
}
declare function useContext<T>(context: Context<T>): T;
declare function use<T>(context: Context<T>): T;
declare function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
declare function createContext<T>(value: T): Context<T>;
declare function useStore<T>(store: { get(): T }): { value: T };
declare function useCallback<T>(fn: T, deps: readonly unknown[]): T;
