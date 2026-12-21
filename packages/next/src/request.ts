/**
 * `@tactiql/runtime/request` in a Next.js build (an alias `withTactiql()` adds): which render a
 * server component is in, from Next.js's store for the work of one render (a request, a
 * prerender, a `'use cache'` scope), and `after()` to release what `<Hydrate>` filed for
 * the HTML pass when the response ended.
 */
// Not from 'next/server': this module is in the client components' bundle too (with
// `<Hydrate>`, in `@tactiql/runtime/react`), where webpack builds refuse an import of `after`
// from it. It runs on the server only.
import { after } from 'next/dist/server/after/index.js';
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external.js';

export interface RenderScope {
  kind: 'request' | 'private' | 'prerender' | 'cache';
  /** Next.js's name for the render (its store's type), for messages. */
  name?: string;
}

/**
 * Every render Next.js 16.5 names (the `type` of its work unit store), and what it is to
 * tactiql: whose its output is. A test reads the installed Next.js's types and fails, naming
 * it, on one missing here; until then an unknown one is a prerender (refused, never a visitor's).
 */
export const STORE_KINDS: Record<string, RenderScope['kind']> = {
  // A visitor's request: the RSC render and the HTML pass of the response.
  request: 'request',
  // For one visitor, with their cookies, but not the response: a runtime prefetch (a fresh
  // render per prefetch, kept by that visitor's router only), and `'use cache: private'`
  // (never stored in a server cache across production requests; in development kept in
  // memory by the request's cookies and headers).
  'prerender-runtime': 'private',
  'private-cache': 'private',
  // Shared: their output serves every visitor (a static shell, the build, revalidation),
  // or they render the request's payload again to validate it (development).
  prerender: 'prerender',
  'prerender-client': 'prerender',
  'prerender-legacy': 'prerender',
  'validation-client': 'prerender',
  'build-time-generator': 'prerender',
  // Shared caches: `'use cache'` and `unstable_cache`, whose entries answer every visitor.
  cache: 'cache',
  'unstable-cache': 'cache',
};

export function currentRender(): RenderScope | undefined {
  const store = workUnitAsyncStorage.getStore() as { type?: string } | undefined;
  if (!store) return undefined;
  const name = String(store.type);
  return { kind: STORE_KINDS[name] ?? 'prerender', name };
}

/**
 * Next.js renders with React's streaming renderer, its payload too: a server api streams a
 * query in parts (`@defer`) by default, its `<Later>` parts after the rest of the page
 * (`connect({ stream: false })` waits for the complete result).
 */
export const rendersInStream = true;

export function afterResponse(release: () => void): boolean {
  try {
    after(release);
    return true;
  } catch {
    return false;
  }
}

/** The signal of each visitor's request, by Next.js's store for it (see `requestSignal`). */
const signals = new WeakMap<object, AbortController>();

/**
 * The signal of the visitor's response this render belongs to (see `@tactiql/runtime/request`):
 * aborted once Next.js closed the response (a redirect or a not-found page answered early, the
 * visitor left, or the last byte went out), which tears down the request's queries still open.
 * Undefined where the render is no visitor's response (a prerender or a cache entry serves
 * others), and in `after()`, which runs once the response closed: a query sent there would be
 * torn down at once, so it runs to its end instead.
 */
export function requestSignal(): AbortSignal | undefined {
  const store = workUnitAsyncStorage.getStore() as { type?: string; phase?: string } | undefined;
  if (!store || store.type !== 'request' || store.phase === 'after') return undefined;
  let controller = signals.get(store);
  if (!controller) {
    const made = new AbortController();
    // Where Next.js runs no after() for the request, nothing would abort it: no signal then.
    if (!afterResponse(() => made.abort(new Error('The response ended')))) return undefined;
    signals.set(store, (controller = made));
  }
  return controller.signal.aborted ? undefined : controller.signal;
}
