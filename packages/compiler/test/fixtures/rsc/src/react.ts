// Stand-ins for what the fixture uses of React: only their types matter.
export function cache<F extends (...args: never[]) => unknown>(fn: F): F {
  return fn;
}
export function use<T>(value: Promise<T>): T {
  return value as never;
}
export function Suspense(props: { fallback?: unknown; children?: unknown }): JSX.Element {
  return props as never;
}
export function useState<S>(initial: S): [S, (next: S) => void] {
  return [initial, () => {}];
}
export function Hydrate(props: { api: unknown; children?: unknown }): JSX.Element {
  return props as never;
}
