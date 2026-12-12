/**
 * What a framework tells `<Hydrate>` about the render it is in, for the visitor's options
 * (`clientComponentsAsVisitor`, see `hydration.ts`) and for an api made once for every
 * request. Without a framework nothing is known: `<Hydrate>` files the visitor's options,
 * entries expire by age, and nothing tells two requests apart. `@tactiql/next` puts its own
 * module in place of this one (an alias `withTactiql()` adds), from Next.js's request store
 * and `after()`.
 */

/**
 * The render a server component is in: a visitor's request; a render for one visitor that is
 * not the response (`private`: Next.js's runtime prefetch, `'use cache: private'`); a render
 * whose output serves other visitors (`prerender`: a build, a static shell); or a cache
 * whose entries answer every visitor (`cache`: `'use cache'`, `unstable_cache`).
 */
export interface RenderScope {
  kind: 'request' | 'private' | 'prerender' | 'cache';
  /** The framework's name for it, for messages. */
  name?: string;
}

/** The render this server component is in, when the framework says. */
export function currentRender(): RenderScope | undefined {
  return undefined;
}

/**
 * Whether the framework renders HTML with a renderer that streams, so a server api streams a
 * query in parts by default (`connect({ stream })`, see `hydration.ts`). Without a framework
 * nothing is known: a server waits for the complete result unless the api says `stream: true`.
 */
export const rendersInStream = false;

/** Runs `release` once the response ended; false when the framework has no way to. */
export function afterResponse(_release: () => void): boolean {
  return false;
}

/**
 * The signal of the visitor's response the current server work belongs to: it aborts once that
 * response is over without needing more of the render (the visitor left, or the answer went out
 * early: a redirect, a not-found page, an error page). A server api's requests are torn down
 * then (`connect({ signal })`, which defaults to this). Undefined where the work is no visitor's
 * response (a prerender, a `'use cache'` scope) or nothing is known.
 */
export function requestSignal(): AbortSignal | undefined {
  return undefined;
}
