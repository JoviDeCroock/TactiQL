/**
 * What a framework tells `<Hydrate>` about the render it is in, for the visitor's options
 * (`clientComponentsAsVisitor`, see `hydration.ts`) and for an api made once for every
 * request. Without a framework nothing is known: `<Hydrate>` files the visitor's options,
 * entries expire by age, and nothing tells two requests apart. `@nogql/next` puts its own
 * module in place of this one (an alias `withNogql()` adds), from Next.js's request store
 * and `after()`.
 */

/** The render a server component is in: a request (a visitor's), or anything else (a prerender, a `'use cache'` scope). */
export interface RenderScope {
  kind: 'request' | 'prerender';
  /** The same object for every server component of one render, another for each render. */
  id: object;
}

/** The render this server component is in, when the framework says. */
export function currentRender(): RenderScope | undefined {
  return undefined;
}

/** Runs `release` once the response ended; false when the framework has no way to. */
export function afterResponse(_release: () => void): boolean {
  return false;
}
