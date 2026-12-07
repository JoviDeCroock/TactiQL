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
declare const process: { env: Record<string, string | undefined> };

// React's own `use`, from a declaration file: the library function, as in an app.
declare module 'react' {
  export function use<T>(value: Promise<T>): T;
}
