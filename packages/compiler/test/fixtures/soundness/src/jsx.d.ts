declare namespace JSX {
  interface IntrinsicElements {
    [name: string]: any;
  }
  interface Element {}
  // `key` on any component, as React's types allow it.
  interface IntrinsicAttributes {
    key?: string | number | bigint | null | undefined;
  }
  interface ElementChildrenAttribute {
    children: {};
  }
}
declare const React: any;
declare function memo<P>(component: (props: P) => JSX.Element | null): (props: P) => JSX.Element | null;
