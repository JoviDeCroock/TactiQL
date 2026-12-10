declare namespace JSX {
  interface IntrinsicElements {
    [name: string]: any;
  }
  interface Element {}
  interface ElementChildrenAttribute {
    children: {};
  }
}
declare const React: any;
declare function memo<P>(component: (props: P) => JSX.Element | null): (props: P) => JSX.Element | null;
