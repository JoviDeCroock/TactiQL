// A library's higher-order components, out of sight.
type ComponentType<P> = (props: P) => JSX.Element | null;
declare function withErrorBoundary<P>(component: ComponentType<P>, options?: { fallback?: unknown }): ComponentType<P>;
declare function forwardRef<T, P>(render: (props: P, ref: T) => JSX.Element | null): (props: P) => JSX.Element | null;
/** Loses the props' type: what it renders cannot be seen. */
declare function connect(component: unknown): (props: any) => JSX.Element | null;
