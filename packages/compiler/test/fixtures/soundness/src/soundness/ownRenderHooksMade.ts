// A function of the project named as React's render hook, written with a body: it wraps what its function returns.
export function useMemo<T>(make: () => T, _deps: readonly unknown[]): { value: T } {
  return { value: make() };
}
